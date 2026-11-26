#include "tun_echo_engine.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <fcntl.h>
#include <mutex>
#include <netinet/in.h>
#include <poll.h>
#include <sstream>
#include <stdexcept>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>
#if !defined(PP_TUN_ECHO_HOST_TEST)
#include <sys/eventfd.h>
#endif

namespace pp::tun {
namespace {
using Clock = std::chrono::steady_clock;
constexpr uint16_t kPort = 39079;
constexpr size_t kMarkerSize = 36;
constexpr size_t kPacketSize = 20 + 8 + kMarkerSize;
constexpr uint32_t kDestination = 0xc0000201; // 192.0.2.1, RFC 5737.
constexpr int kPollSliceMs = 100;

bool ValidMarker(const std::string &marker) {
  if (marker.size() != kMarkerSize) return false;
  for (size_t i = 0; i < marker.size(); ++i) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (marker[i] != '-') return false;
    } else if (!((marker[i] >= '0' && marker[i] <= '9') ||
                 (marker[i] >= 'a' && marker[i] <= 'f'))) {
      return false;
    }
  }
  return true;
}

std::string ErrnoMessage(const char *operation, int code) {
  return std::string(operation) + " errno=" + std::to_string(code);
}

void SetOwnedFlags(int fd) {
  const int flags = fcntl(fd, F_GETFL);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0)
    throw std::runtime_error(ErrnoMessage("Set nonblocking", errno));
  const int descriptorFlags = fcntl(fd, F_GETFD);
  if (descriptorFlags < 0 || fcntl(fd, F_SETFD, descriptorFlags | FD_CLOEXEC) < 0)
    throw std::runtime_error(ErrnoMessage("Set close-on-exec", errno));
}

uint16_t Read16(const uint8_t *p) {
  return static_cast<uint16_t>((static_cast<uint16_t>(p[0]) << 8) | p[1]);
}
void Write16(uint8_t *p, uint16_t value) {
  p[0] = static_cast<uint8_t>(value >> 8);
  p[1] = static_cast<uint8_t>(value);
}
uint32_t Sum(const uint8_t *p, size_t length, uint32_t sum = 0) {
  while (length >= 2) {
    sum += Read16(p);
    p += 2;
    length -= 2;
  }
  if (length) sum += static_cast<uint32_t>(*p) << 8;
  return sum;
}
uint16_t Checksum(uint32_t sum) {
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return static_cast<uint16_t>(~sum);
}
uint32_t UdpSum(const uint8_t *packet) {
  return Sum(packet + 20, 8 + kMarkerSize,
             Sum(packet + 12, 8) + 17 + 8 + kMarkerSize);
}

// Exact fixture only: no options, fragments, absent UDP checksum or padding.
bool EchoPacket(uint8_t *packet, size_t size, const std::string &marker) {
  if (size != kPacketSize || packet[0] != 0x45 ||
      Read16(packet + 2) != size || packet[8] == 0 || packet[9] != 17 ||
      (Read16(packet + 6) & 0xbfff) != 0 ||
      packet[16] != 192 || packet[17] != 0 || packet[18] != 2 || packet[19] != 1 ||
      Read16(packet + 20) == 0 || Read16(packet + 22) != kPort ||
      Read16(packet + 24) != 8 + kMarkerSize || Read16(packet + 26) == 0 ||
      Checksum(Sum(packet, 20)) != 0 || Checksum(UdpSum(packet)) != 0 ||
      std::memcmp(packet + 28, marker.data(), kMarkerSize) != 0)
    return false;
  for (size_t i = 0; i < 4; ++i) std::swap(packet[12 + i], packet[16 + i]);
  std::swap(packet[20], packet[22]);
  std::swap(packet[21], packet[23]);
  packet[8] = 64;
  Write16(packet + 10, 0);
  Write16(packet + 10, Checksum(Sum(packet, 20)));
  Write16(packet + 26, 0);
  const uint16_t udpChecksum = Checksum(UdpSum(packet));
  Write16(packet + 26, udpChecksum == 0 ? 0xffff : udpChecksum);
  return true;
}

int PollTimeout(Clock::time_point deadline) {
  const auto remaining = deadline - Clock::now();
  if (remaining <= Clock::duration::zero()) return 0;
  const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(remaining).count();
  return static_cast<int>(std::min<int64_t>(kPollSliceMs, std::max<int64_t>(1, ms)));
}

std::string FixtureResult(bool sent, bool received, bool closed, const std::string &error) {
  // Errors below contain only fixed operation names and numeric errno values.
  std::ostringstream out;
  out << "{\"version\":1,\"sent\":" << (sent ? "true" : "false")
      << ",\"received\":" << (received ? "true" : "false")
      << ",\"closed\":" << (closed ? "true" : "false")
      << ",\"error\":\"" << error.substr(0, 120) << "\"}";
  return out.str();
}
struct OwnedSocket {
  int fd = -1;
  ~OwnedSocket() { if (fd >= 0) close(fd); }
  bool Close() {
    const int closing = fd;
    fd = -1; // Never retry close on a number that the OS may have reused.
    return closing < 0 || close(closing) == 0;
  }
};

// Returns the source port of an IPv4 TCP packet to the watched port, or -1.
int WatchedSourcePort(const uint8_t *packet, size_t size, uint16_t port, bool &syn) {
  if (port == 0 || size < 20 || (packet[0] >> 4) != 4) return -1;
  const size_t header = static_cast<size_t>(packet[0] & 0x0f) * 4;
  if (header < 20 || size < header + 14 || packet[9] != 6 ||
      (Read16(packet + 6) & 0x1fff) != 0) return -1;
  if (Read16(packet + header + 2) != port) return -1;
  syn = (packet[header + 13] & 0x02) != 0;
  return Read16(packet + header);
}
// Binding experiment: the source port of an unfragmented IPv4 UDP packet to port 53 or 5353, or -1.
int WatchedUdpSourcePort(const uint8_t *packet, size_t size) {
  if (size < 20 || (packet[0] >> 4) != 4) return -1;
  const size_t header = static_cast<size_t>(packet[0] & 0x0f) * 4;
  if (header < 20 || size < header + 8 || packet[9] != 17 || (Read16(packet + 6) & 0x1fff) != 0) return -1;
  const uint16_t destination = Read16(packet + header + 2);
  return destination == 53 || destination == 5353 ? Read16(packet + header) : -1;
}
constexpr size_t kMaxWatchPorts = 8;
} // namespace

struct Session::Impl {
  Impl(std::string value, uint16_t port) : marker(std::move(value)), watchPort(port) {}
  const std::string marker;
  const uint16_t watchPort;
  std::atomic<uint64_t> watchPackets{0}, watchSyn{0}, watchUdp{0};
  mutable std::mutex watchMutex;
  std::vector<uint16_t> watchPorts, watchUdpPorts;
  int duplicate = -1, wake = -1, wakeWriter = -1;
  std::thread worker;
  std::mutex stopMutex, wakeMutex;
  mutable std::mutex errorMutex;
  std::string error;
  std::atomic<bool> cancelled{false}, stopped{false};
  std::atomic<bool> duplicateClosed{false}, wakeClosed{false};
  std::atomic<unsigned> activeWorkers{0};
  std::atomic<uint64_t> readPackets{0}, writePackets{0}, rejectedPackets{0};

  void Fail(const std::string &message) {
    std::lock_guard<std::mutex> lock(errorMutex);
    if (error.empty()) error = message.substr(0, 120);
  }
  bool Wait(short events, Clock::time_point deadline) {
    while (!cancelled) {
      const int timeout = PollTimeout(deadline);
      if (timeout == 0) { Fail("TUN deadline expired"); return false; }
      pollfd fds[2] = {{duplicate, events, 0}, {wake, POLLIN, 0}};
      const int result = poll(fds, 2, timeout);
      if (cancelled) return false;
      if (result < 0) {
        if (errno == EINTR) continue;
        Fail(ErrnoMessage("TUN poll", errno)); return false;
      }
      if (result == 0) continue;
      if (fds[1].revents != 0) { Fail("Unexpected wake event"); return false; }
      if (fds[0].revents & (POLLERR | POLLHUP | POLLNVAL)) {
        Fail("TUN poll descriptor error"); return false;
      }
      if (fds[0].revents & events) return true;
    }
    return false;
  }
  void Run() {
    const auto deadline = Clock::now() + std::chrono::seconds(15);
    std::array<uint8_t, 65536> packet{};
    while (Wait(POLLIN, deadline)) {
      if (cancelled) break;
      const ssize_t size = read(duplicate, packet.data(), packet.size());
      if (size < 0) {
        if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
        Fail(ErrnoMessage("TUN read", errno)); break;
      }
      if (size == 0) { Fail("TUN read reached EOF"); break; }
      ++readPackets;
      bool syn = false;
      const int source = WatchedSourcePort(packet.data(), static_cast<size_t>(size), watchPort, syn);
      if (source >= 0) {
        ++watchPackets;
        if (syn) ++watchSyn;
        std::lock_guard<std::mutex> lock(watchMutex);
        const auto value = static_cast<uint16_t>(source);
        if (watchPorts.size() < kMaxWatchPorts &&
            std::find(watchPorts.begin(), watchPorts.end(), value) == watchPorts.end())
          watchPorts.push_back(value);
      }
      const int udpSource = watchPort == 0 ? -1 : WatchedUdpSourcePort(packet.data(), static_cast<size_t>(size));
      if (udpSource >= 0) {
        ++watchUdp;
        std::lock_guard<std::mutex> lock(watchMutex);
        const auto value = static_cast<uint16_t>(udpSource);
        if (watchUdpPorts.size() < kMaxWatchPorts &&
            std::find(watchUdpPorts.begin(), watchUdpPorts.end(), value) == watchUdpPorts.end())
          watchUdpPorts.push_back(value);
      }
      if (!EchoPacket(packet.data(), static_cast<size_t>(size), marker)) {
        ++rejectedPackets;
        continue;
      }
      bool written = false;
      while (!cancelled && Wait(POLLOUT, deadline)) {
        if (cancelled) break;
        const ssize_t count = write(duplicate, packet.data(), static_cast<size_t>(size));
        if (count < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK))
          continue;
        if (count != size) {
          Fail(count < 0 ? ErrnoMessage("TUN write", errno) : "TUN short write");
          break;
        }
        ++writePackets;
        written = true;
        break;
      }
      if (!written) break;
    }
  }
};

Session::Session(const std::string &marker, uint16_t watchPort) : impl_(new Impl(marker, watchPort)) {}
Session::~Session() { Stop(); }

std::shared_ptr<Session> Session::Start(int borrowedFd, const std::string &marker, uint16_t watchPort) {
  if (watchPort == kPort) throw std::invalid_argument("Watch port must differ from the UDP fixture port");
  if (!ValidMarker(marker)) throw std::invalid_argument("Expected lowercase UUID marker");
  if (borrowedFd < 0) throw std::invalid_argument("Expected an open nonblocking TUN");
  const int flags = fcntl(borrowedFd, F_GETFL);
  if (flags < 0) throw std::runtime_error(ErrnoMessage("Read borrowed TUN flags", errno));
  if (!(flags & O_NONBLOCK)) throw std::invalid_argument("Borrowed TUN must be nonblocking");
  auto session = std::shared_ptr<Session>(new Session(marker, watchPort));
  auto &s = *session->impl_;
  s.duplicate = fcntl(borrowedFd, F_DUPFD_CLOEXEC, 3);
  if (s.duplicate < 0) throw std::runtime_error(ErrnoMessage("Duplicate TUN", errno));
#if defined(PP_TUN_ECHO_HOST_TEST)
  // macOS host control-flow tests use a pipe; target eventfd remains unverified.
  int descriptors[2];
  if (pipe(descriptors) != 0) throw std::runtime_error(ErrnoMessage("Create test wake pipe", errno));
  s.wake = descriptors[0];
  s.wakeWriter = descriptors[1];
  SetOwnedFlags(s.wake);
  SetOwnedFlags(s.wakeWriter);
#else
  s.wake = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
  if (s.wake < 0) throw std::runtime_error(ErrnoMessage("Create wake eventfd", errno));
  s.wakeWriter = s.wake;
#endif
  s.activeWorkers = 1;
  try {
    s.worker = std::thread([&s] {
      try { s.Run(); }
      catch (...) { s.Fail("TUN worker exception"); }
      s.activeWorkers = 0;
    });
  } catch (...) {
    s.activeWorkers = 0;
    throw std::runtime_error("Cannot create TUN worker");
  }
  return session;
}

void Session::Cancel() {
  auto &s = *impl_;
  s.cancelled = true;
  std::lock_guard<std::mutex> lock(s.wakeMutex);
  if (s.wakeWriter < 0) return;
  const uint64_t value = 1;
  const ssize_t count = write(s.wakeWriter, &value, sizeof(value));
  if (count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) return;
  if (count != static_cast<ssize_t>(sizeof(value)))
    s.Fail(count < 0 ? ErrnoMessage("Wake write", errno) : "Wake short write");
}

void Session::Stop() {
  auto &s = *impl_;
  std::lock_guard<std::mutex> stop(s.stopMutex);
  if (s.stopped) return;
  Cancel();
  if (s.worker.joinable()) s.worker.join();
  const auto closeOwned = [&s](int fd, const char *operation) {
    if (fd < 0 || close(fd) == 0) return true;
    s.Fail(ErrnoMessage(operation, errno));
    return false;
  };
  s.duplicateClosed = closeOwned(s.duplicate, "Close TUN duplicate");
  s.duplicate = -1;
  {
    std::lock_guard<std::mutex> wake(s.wakeMutex);
    const bool readClosed = closeOwned(s.wake, "Close wake reader");
    const bool writeClosed = s.wakeWriter == s.wake ||
                            closeOwned(s.wakeWriter, "Close wake writer");
    s.wakeClosed = readClosed && writeClosed;
    s.wake = s.wakeWriter = -1;
  }
  s.stopped = true;
}

std::string Session::Snapshot() const {
  const auto &s = *impl_;
  std::lock_guard<std::mutex> lock(s.errorMutex);
  const char *state = !s.error.empty() ? "failed" : s.stopped ? "stopped" :
                      s.cancelled ? "stopping" : "running";
  // Completion counts are sampled before the monotonic input count, preserving
  // written + rejected <= read even while the worker finishes a packet.
  const auto written = s.writePackets.load();
  const auto rejected = s.rejectedPackets.load();
  const auto read = s.readPackets.load();
  std::ostringstream out;
  out << "{\"version\":1,\"state\":\"" << state << "\",\"readPackets\":" << read
      << ",\"writePackets\":" << written << ",\"rejectedPackets\":" << rejected
      << ",\"activeWorkers\":" << s.activeWorkers
      << ",\"duplicateClosed\":" << (s.duplicateClosed ? "true" : "false")
      << ",\"wakeClosed\":" << (s.wakeClosed ? "true" : "false")
      << ",\"error\":\"" << s.error << "\"}";
  return out.str();
}

std::string Session::WatchSnapshot() const {
  const auto &s = *impl_;
  std::lock_guard<std::mutex> lock(s.watchMutex);
  std::ostringstream out;
  out << "{\"version\":1,\"packets\":" << s.watchPackets.load() << ",\"syn\":" << s.watchSyn.load()
      << ",\"sourcePorts\":[";
  for (size_t i = 0; i < s.watchPorts.size(); ++i) out << (i ? "," : "") << s.watchPorts[i];
  out << "],\"udp\":" << s.watchUdp.load() << ",\"udpSourcePorts\":[";
  for (size_t i = 0; i < s.watchUdpPorts.size(); ++i) out << (i ? "," : "") << s.watchUdpPorts[i];
  out << "]}";
  return out.str();
}

bool Session::Released() const {
  const auto &s = *impl_;
  return s.stopped && s.activeWorkers == 0 && s.duplicateClosed && s.wakeClosed;
}

std::string SendFixture(const std::string &marker) {
  if (!ValidMarker(marker)) return FixtureResult(false, false, true, "Expected lowercase UUID marker");
  OwnedSocket socket;
  socket.fd = ::socket(AF_INET, SOCK_DGRAM, 0);
  if (socket.fd < 0) return FixtureResult(false, false, true, ErrnoMessage("Create fixture socket", errno));
  bool sent = false, received = false;
  std::string error;
  try { SetOwnedFlags(socket.fd); }
  catch (const std::exception &failure) { error = failure.what(); }
  sockaddr_in destination{};
  destination.sin_family = AF_INET;
  destination.sin_addr.s_addr = htonl(kDestination);
  destination.sin_port = htons(kPort);
  const auto deadline = Clock::now() + std::chrono::seconds(3);
  while (error.empty() && !received) {
    const int timeout = PollTimeout(deadline);
    if (timeout == 0) { error = "Fixture deadline expired"; break; }
    pollfd descriptor{socket.fd, static_cast<short>(sent ? POLLIN : POLLOUT), 0};
    const int ready = poll(&descriptor, 1, timeout);
    if (ready < 0) {
      if (errno == EINTR) continue;
      error = ErrnoMessage("Fixture poll", errno); break;
    }
    if (ready == 0) continue;
    if (descriptor.revents & (POLLERR | POLLHUP | POLLNVAL)) {
      error = "Fixture socket poll error"; break;
    }
    if (!(descriptor.revents & descriptor.events)) continue;
    if (!sent) {
      const ssize_t count = sendto(socket.fd, marker.data(), marker.size(), 0,
          reinterpret_cast<const sockaddr *>(&destination), sizeof(destination));
      if (count < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) continue;
      if (count != static_cast<ssize_t>(marker.size())) {
        error = count < 0 ? ErrnoMessage("Fixture send", errno) : "Fixture short send"; break;
      }
      sent = true;
    } else {
      std::array<char, 128> response{};
      sockaddr_in peer{};
      socklen_t peerSize = sizeof(peer);
      const ssize_t count = recvfrom(socket.fd, response.data(), response.size(), 0,
                                    reinterpret_cast<sockaddr *>(&peer), &peerSize);
      if (count < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) continue;
      if (count < 0) { error = ErrnoMessage("Fixture receive", errno); break; }
      if (peerSize != sizeof(peer) || peer.sin_family != AF_INET ||
          peer.sin_addr.s_addr != destination.sin_addr.s_addr || peer.sin_port != destination.sin_port ||
          count != static_cast<ssize_t>(marker.size()) ||
          std::memcmp(response.data(), marker.data(), marker.size()) != 0) {
        error = "Unexpected fixture reply"; break;
      }
      received = true;
    }
  }
  const bool closed = socket.Close();
  if (!closed && error.empty()) error = ErrnoMessage("Close fixture socket", errno);
  return FixtureResult(sent, received, closed, error);
}

} // namespace pp::tun
