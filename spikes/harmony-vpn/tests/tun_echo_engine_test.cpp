// Host socketpair tests exercise packet and ownership behavior, not real TUN I/O.
#include "tun_echo_engine.h"

#include <algorithm>
#include <array>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <functional>
#include <iostream>
#include <poll.h>
#include <set>
#include <stdexcept>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

using pp::tun::Session;
using Clock = std::chrono::steady_clock;
static const std::string marker = "01234567-89ab-cdef-0123-456789abcdef";
static void Check(bool condition, const char *message) {
  if (!condition) { std::cerr << "FAIL: " << message << '\n'; std::exit(1); }
}
static uint16_t Word(const std::vector<uint8_t> &p, size_t offset) {
  return static_cast<uint16_t>(256 * p.at(offset) + p.at(offset + 1));
}
static void Put(std::vector<uint8_t> &p, size_t offset, uint16_t value) {
  p.at(offset) = static_cast<uint8_t>(value / 256);
  p.at(offset + 1) = static_cast<uint8_t>(value % 256);
}
static uint16_t ReferenceChecksum(const std::vector<uint8_t> &bytes) {
  uint32_t sum = 0;
  for (size_t i = 0; i < bytes.size(); ++i)
    sum += static_cast<uint32_t>(bytes[i]) << (i % 2 == 0 ? 8 : 0);
  sum = (sum & 65535) + (sum >> 16);
  sum = (sum & 65535) + (sum >> 16);
  return static_cast<uint16_t>(sum ^ 65535);
}
static std::vector<uint8_t> UdpPseudo(const std::vector<uint8_t> &packet) {
  std::vector<uint8_t> result(packet.begin() + 12, packet.begin() + 20);
  result.insert(result.end(), {0, 17, 0, 44});
  result.insert(result.end(), packet.begin() + 20, packet.end());
  return result;
}
static void RepairChecksums(std::vector<uint8_t> &packet) {
  Put(packet, 10, 0);
  Put(packet, 10, ReferenceChecksum({packet.begin(), packet.begin() + 20}));
  Put(packet, 26, 0);
  const uint16_t checksum = ReferenceChecksum(UdpPseudo(packet));
  Put(packet, 26, checksum ? checksum : 65535);
}
static std::vector<uint8_t> Packet() {
  std::vector<uint8_t> packet(64);
  packet[0] = 0x45;
  Put(packet, 2, 64);
  Put(packet, 4, 0x1234);
  Put(packet, 6, 0x4000); // DF is legal; fragmentation is not.
  packet[8] = 64;
  packet[9] = 17;
  packet[12] = 192; packet[14] = 2; packet[15] = 2;
  packet[16] = 192; packet[18] = 2; packet[19] = 1;
  Put(packet, 20, 42000);
  Put(packet, 22, 39079);
  Put(packet, 24, 44);
  std::copy(marker.begin(), marker.end(), packet.begin() + 28);
  RepairChecksums(packet);
  return packet;
}
struct Carrier {
  int fd[2] = {-1, -1};
  explicit Carrier(bool nonblocking = true) {
    Check(socketpair(AF_UNIX, SOCK_DGRAM, 0, fd) == 0, "create datagram carrier");
    if (nonblocking) for (int value : fd)
      Check(fcntl(value, F_SETFL, fcntl(value, F_GETFL) | O_NONBLOCK) == 0, "set carrier nonblocking");
  }
  ~Carrier() { for (int value : fd) if (value >= 0) close(value); }
};
static std::set<int> OpenDescriptors() {
  std::set<int> result;
  // This bounded fixture uses only a few descriptors; fail instead of missing
  // ownership observations if the host starts it with a dense descriptor table.
  Check(fcntl(255, F_GETFD) == -1 && errno == EBADF, "fixture descriptor bound");
  for (int fd = 0; fd < 255; ++fd) if (fcntl(fd, F_GETFD) != -1) result.insert(fd);
  return result;
}
static void Await(const std::function<bool()> &condition, std::chrono::milliseconds limit,
                  const char *message) {
  const auto deadline = Clock::now() + limit;
  while (!condition() && Clock::now() < deadline) std::this_thread::sleep_for(std::chrono::milliseconds(1));
  Check(condition(), message);
}
static bool Has(const std::shared_ptr<Session> &session, const std::string &field) {
  return session->Snapshot().find(field) != std::string::npos;
}
static void Send(int fd, const std::vector<uint8_t> &packet) {
  Check(send(fd, packet.data(), packet.size(), 0) == static_cast<ssize_t>(packet.size()), "send carrier packet");
}
static std::vector<uint8_t> Receive(int fd) {
  pollfd p{fd, POLLIN, 0};
  Check(poll(&p, 1, 1500) == 1 && (p.revents & POLLIN), "echo arrives at carrier peer");
  std::vector<uint8_t> packet(128);
  const ssize_t length = recv(fd, packet.data(), packet.size(), 0);
  Check(length == 64, "exact response datagram length");
  packet.resize(static_cast<size_t>(length));
  return packet;
}
static void CheckResponse(const std::vector<uint8_t> &response) {
  Check(response[12] == 192 && response[13] == 0 && response[14] == 2 && response[15] == 1 &&
        response[16] == 192 && response[17] == 0 && response[18] == 2 && response[19] == 2,
        "response reverses source/destination addresses");
  Check(Word(response, 20) == 39079 && Word(response, 22) == 42000, "response reverses ports");
  Check(ReferenceChecksum({response.begin(), response.begin() + 20}) == 0 &&
        ReferenceChecksum(UdpPseudo(response)) == 0, "response has valid IP and UDP checksums");
  Check(std::equal(marker.begin(), marker.end(), response.begin() + 28), "response retains exact payload marker");
}
static void CheckStopped(const std::shared_ptr<Session> &session) {
  Check(session->Released() && Has(session, "\"state\":\"stopped\"") && Has(session, "\"activeWorkers\":0") &&
        Has(session, "\"duplicateClosed\":true") && Has(session, "\"wakeClosed\":true") &&
        Has(session, "\"error\":\"\""), "stopped session reports released resources without errors");
}
int main() {
  {
    Carrier blocking(false);
    const auto before = OpenDescriptors();
    bool rejected = false;
    try { Session::Start(blocking.fd[0], marker); } catch (const std::exception &) { rejected = true; }
    Check(rejected && OpenDescriptors() == before, "blocking borrowed fd is rejected without allocation");
    Check(!(fcntl(blocking.fd[0], F_GETFL) & O_NONBLOCK), "rejection leaves borrowed flags unchanged");
    Carrier carrier;
    for (const std::string &bad : {std::string(), std::string("bad"),
         std::string("01234567-89AB-cdef-0123-456789abcdef"), std::string("01234567_89ab-cdef-0123-456789abcdef")}) {
      rejected = false;
      try { Session::Start(carrier.fd[0], bad); } catch (const std::invalid_argument &) { rejected = true; }
      Check(rejected, "invalid marker rejected");
    }
    rejected = false;
    try { Session::Start(-1, marker); } catch (const std::exception &) { rejected = true; }
    Check(rejected, "invalid fd rejected");
    const auto fixture = pp::tun::SendFixture("bad");
    Check(fixture.find("\"sent\":false") != std::string::npos &&
          fixture.find("\"closed\":true") != std::string::npos, "invalid sender marker sends nothing");
    std::cout << "PASS: invalid inputs preserve borrowed descriptor flags\n";
  }
  {
    Carrier carrier;
    const auto before = OpenDescriptors();
    const int originalFlags = fcntl(carrier.fd[0], F_GETFL);
    const int originalDescriptorFlags = fcntl(carrier.fd[0], F_GETFD);
    auto session = Session::Start(carrier.fd[0], marker);
    const auto during = OpenDescriptors();
    for (int fd : during) if (!before.count(fd))
      Check((fcntl(fd, F_GETFD) & FD_CLOEXEC) != 0, "new engine descriptors are close-on-exec");
    const auto packet = Packet();
    Send(carrier.fd[1], packet);
    CheckResponse(Receive(carrier.fd[1]));
    std::vector<std::vector<uint8_t>> bad;
    const auto changed = [&](size_t index, uint8_t value, bool repair = true) {
      auto p = packet; p[index] = value; if (repair) RepairChecksums(p); bad.push_back(p);
    };
    changed(0, 0x65); changed(0, 0x46); // Version / IHL.
    changed(3, 63); changed(6, 0x20); changed(7, 1); changed(6, 0x80);
    changed(8, 0); changed(9, 6); changed(19, 3); // TTL / protocol / target.
    changed(23, 0); changed(25, 43); // Destination port / UDP length.
    auto p = packet; Put(p, 20, 0); RepairChecksums(p); bad.push_back(p);
    changed(10, static_cast<uint8_t>(packet[10] ^ 1), false);
    changed(26, static_cast<uint8_t>(packet[26] ^ 1), false);
    p = packet; Put(p, 26, 0); bad.push_back(p);
    changed(28, '9'); // Wrong marker with otherwise valid checksums.
    p = packet; p.pop_back(); bad.push_back(p);
    p = packet; p.push_back(0); bad.push_back(p);
    for (const auto &invalid : bad) Send(carrier.fd[1], invalid);
    Await([&] { return Has(session, "\"rejectedPackets\":" + std::to_string(bad.size()) + ","); },
          std::chrono::milliseconds(1500), "every malformed fixture is rejected");
    pollfd available{carrier.fd[1], POLLIN, 0};
    Check(poll(&available, 1, 0) == 0, "rejected packets produce no datagrams");
    Send(carrier.fd[1], packet);
    CheckResponse(Receive(carrier.fd[1]));
    session->Cancel();
    Await([&] { return Has(session, "\"activeWorkers\":0"); }, std::chrono::milliseconds(1000),
          "cancel wakes an idle reader without Stop");
    Check(Has(session, "\"duplicateClosed\":false") && Has(session, "\"wakeClosed\":false"),
          "cancel preserves owned descriptors for Stop");
    const auto stopStart = Clock::now();
    std::vector<std::thread> callers;
    for (int i = 0; i < 8; ++i) callers.emplace_back([session] { session->Cancel(); session->Stop(); });
    for (auto &caller : callers) caller.join();
    Check(Clock::now() - stopStart < std::chrono::seconds(1), "concurrent idle stop completes promptly");
    CheckStopped(session);
    const auto stopped = session->Snapshot();
    session->Stop(); session->Cancel();
    Check(session->Snapshot() == stopped, "repeated stop/cancel preserves terminal snapshot");
    Check(OpenDescriptors() == before, "Stop closes all actual engine descriptors");
    // macOS adds an internal F_GETFL bit after socket writes even without this
    // engine. Compare the public status flags and independent descriptor flags.
    const int statusMask = O_ACCMODE | O_NONBLOCK | O_APPEND | O_ASYNC | O_SYNC | O_DSYNC;
    const int finalFlags = fcntl(carrier.fd[0], F_GETFL);
    Check(finalFlags >= 0 && (finalFlags & statusMask) == (originalFlags & statusMask) &&
          fcntl(carrier.fd[0], F_GETFD) == originalDescriptorFlags,
          "original borrowed descriptor remains open with unchanged public flags");
    auto restart = Session::Start(carrier.fd[0], marker);
    Send(carrier.fd[1], packet); CheckResponse(Receive(carrier.fd[1]));
    restart->Stop(); CheckStopped(restart);
    std::cout << "PASS: real datagram echo, " << bad.size() << " malformed fixtures, cancellation, concurrent stop and restart\n";
  }
  {
    Carrier carrier;
    const auto before = OpenDescriptors();
    auto session = Session::Start(carrier.fd[0], marker);
    Await([&] { return Has(session, "\"activeWorkers\":0"); }, std::chrono::milliseconds(16500),
          "15-second total deadline exits the reader");
    Check(!session->Released() && Has(session, "TUN deadline expired") && Has(session, "\"duplicateClosed\":false") &&
          Has(session, "\"wakeClosed\":false"), "deadline is failure and does not claim resource release");
    session->Stop();
    Check(session->Released() && Has(session, "\"state\":\"failed\"") && Has(session, "\"duplicateClosed\":true") &&
          Has(session, "\"wakeClosed\":true"), "Stop retains deadline error while releasing resources");
    Check(OpenDescriptors() == before, "deadline cleanup closes actual owned descriptors");
    std::cout << "PASS: 15-second deadline remains failed until explicit cleanup\n";
  }
  {
    const uint32_t watched = 0x0a000002; // 10.0.0.2, a fixture value only.
    Carrier carrier;
    bool rejected = false;
    try { Session::Start(carrier.fd[0], marker, 39079); } catch (const std::invalid_argument &) { rejected = true; }
    Check(rejected, "watch on the UDP fixture port rejected");
    const auto tcp = [](uint32_t destination, uint16_t source, uint16_t port, uint8_t flags) {
      std::vector<uint8_t> p(40);
      p[0] = 0x45; Put(p, 2, 40); p[8] = 64; p[9] = 6;
      p[12] = 192; p[13] = 0; p[14] = 2; p[15] = 2;
      for (int i = 0; i < 4; ++i) p[16 + i] = static_cast<uint8_t>(destination >> (24 - 8 * i));
      Put(p, 20, source); Put(p, 22, port); p[32] = 0x50; p[33] = flags;
      return p;
    };
    auto session = Session::Start(carrier.fd[0], marker, 39080);
    Send(carrier.fd[1], tcp(watched, 51000, 39080, 0x02));
    Send(carrier.fd[1], tcp(watched, 51000, 39080, 0x02)); // SYN retransmission, same port.
    Send(carrier.fd[1], tcp(watched, 51002, 39080, 0x10)); // ACK, not SYN.
    Send(carrier.fd[1], tcp(watched, 51004, 39081, 0x02)); // Other port.
    Send(carrier.fd[1], tcp(0xc0000201, 51006, 39080, 0x02)); // Any destination address counts.
    auto fragment = tcp(watched, 51008, 39080, 0x02); Put(fragment, 6, 0x0001);
    Send(carrier.fd[1], fragment);
    // Binding experiment: UDP to 53 and 5353 counts with source ports; other UDP ports do not.
    const auto udp = [](uint32_t destination, uint16_t source, uint16_t port) {
      std::vector<uint8_t> p(28);
      p[0] = 0x45; Put(p, 2, 28); p[8] = 64; p[9] = 17;
      p[12] = 192; p[13] = 0; p[14] = 2; p[15] = 2;
      for (int i = 0; i < 4; ++i) p[16 + i] = static_cast<uint8_t>(destination >> (24 - 8 * i));
      Put(p, 20, source); Put(p, 22, port); Put(p, 24, 8);
      return p;
    };
    Send(carrier.fd[1], udp(watched, 52000, 53));
    Send(carrier.fd[1], udp(0xe00000fb, 52002, 5353)); // 224.0.0.251, multicast DNS.
    Send(carrier.fd[1], udp(watched, 52004, 123));     // Not watched.
    Send(carrier.fd[1], Packet());
    CheckResponse(Receive(carrier.fd[1]));
    // The read counter is published before the reply and reject counters; wait for all three.
    Await([&] {
      return Has(session, "\"readPackets\":10,") && Has(session, "\"writePackets\":1,") &&
          Has(session, "\"rejectedPackets\":9,");
    }, std::chrono::milliseconds(1500), "watch packets read");
    Check(session->WatchSnapshot() == "{\"version\":1,\"packets\":4,\"syn\":3,\"sourcePorts\":[51000,51002,51006],"
          "\"udp\":2,\"udpSourcePorts\":[52000,52002]}",
          "watch counts unfragmented TCP to the port and UDP to 53/5353 on any address with distinct source ports");
    Check(Has(session, "\"writePackets\":1,") && Has(session, "\"rejectedPackets\":9,"),
          "watched packets are never answered");
    pollfd available{carrier.fd[1], POLLIN, 0};
    Check(poll(&available, 1, 0) == 0, "watched TCP produces no reply");
    session->Stop(); CheckStopped(session);
    auto plain = Session::Start(carrier.fd[0], marker);
    Send(carrier.fd[1], tcp(watched, 51000, 39080, 0x02));
    Await([&] { return Has(plain, "\"readPackets\":1,"); }, std::chrono::milliseconds(1500), "unwatched read");
    Check(plain->WatchSnapshot() == "{\"version\":1,\"packets\":0,\"syn\":0,\"sourcePorts\":[],\"udp\":0,"
          "\"udpSourcePorts\":[]}",
          "session without watch records nothing");
    plain->Stop(); CheckStopped(plain);
    std::cout << "PASS: TCP endpoint watch counts, filters and never answers\n";
  }
  std::cout << "Host datagram carrier and test pipe wake only; no target TUN/eventfd or SendFixture network claim.\n";
}
