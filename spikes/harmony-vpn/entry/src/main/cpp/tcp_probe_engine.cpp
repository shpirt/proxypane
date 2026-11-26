#include "tcp_probe_engine.h"

#include <ifaddrs.h>
#include <net/if.h>

#include <arpa/inet.h>
#include <array>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <sstream>
#include <stdexcept>
#include <sys/socket.h>
#include <unistd.h>

namespace pp::tcp {
namespace {
using Clock = std::chrono::steady_clock;
constexpr size_t kMarkerSize = 36;
constexpr int kPollSliceMs = 100;

bool ValidMarker(const std::string &marker) {
  if (marker.size() != kMarkerSize) return false;
  for (size_t i = 0; i < marker.size(); ++i) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (marker[i] != '-') return false;
    } else if (!((marker[i] >= '0' && marker[i] <= '9') || (marker[i] >= 'a' && marker[i] <= 'f'))) {
      return false;
    }
  }
  return true;
}

std::string ErrnoMessage(const char *operation, int code) {
  return std::string(operation) + " errno=" + std::to_string(code);
}

int PollTimeout(Clock::time_point deadline) {
  const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now()).count();
  if (remaining <= 0) return 0;
  return static_cast<int>(remaining < kPollSliceMs ? remaining : kPollSliceMs);
}

// Waits for events; returns 1 ready, 0 deadline, -1 descriptor error (errno-like code in error).
int Wait(int fd, short events, Clock::time_point deadline, std::string &error) {
  while (true) {
    const int timeout = PollTimeout(deadline);
    if (timeout == 0) return 0;
    pollfd descriptor{fd, events, 0};
    const int ready = poll(&descriptor, 1, timeout);
    if (ready < 0) {
      if (errno == EINTR) continue;
      error = ErrnoMessage("TCP poll", errno);
      return -1;
    }
    if (ready == 0) continue;
    if (descriptor.revents & POLLNVAL) { error = "TCP poll invalid descriptor"; return -1; }
    // POLLERR/POLLHUP are reported to the caller, which reads SO_ERROR or recv.
    return 1;
  }
}
} // namespace

const char *OutcomeName(Probe::Outcome value) {
  switch (value) {
    case Probe::Outcome::Protected: return "protected";
    case Probe::Outcome::Unprotected: return "unprotected";
    case Probe::Outcome::Rejected: return "rejected";
    default: return "pending";
  }
}

Probe::Probe(uint32_t address, uint16_t port, std::string marker)
    : address_(address), port_(port), marker_(std::move(marker)) {}

Probe::~Probe() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (fd_ >= 0) close(fd_);
  fd_ = -1;
}

std::shared_ptr<Probe> Probe::Prepare(const std::string &address, int port, const std::string &marker) {
  in_addr parsed{};
  if (address.size() < 7 || address.size() > 15 || inet_pton(AF_INET, address.c_str(), &parsed) != 1 ||
      parsed.s_addr == 0)
    throw std::invalid_argument("Expected IPv4 literal");
  if (port < 1 || port > 65535) throw std::invalid_argument("Expected TCP port 1-65535");
  if (!ValidMarker(marker)) throw std::invalid_argument("Expected lowercase UUID marker");
  auto probe = std::shared_ptr<Probe>(new Probe(ntohl(parsed.s_addr), static_cast<uint16_t>(port), marker));
  const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) throw std::runtime_error(ErrnoMessage("Create TCP socket", errno));
  probe->fd_ = fd; // Owned from here; the destructor closes it on any failure below.
  const int flags = fcntl(fd, F_GETFL);
  const int descriptorFlags = fcntl(fd, F_GETFD);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0 ||
      descriptorFlags < 0 || fcntl(fd, F_SETFD, descriptorFlags | FD_CLOEXEC) < 0)
    throw std::runtime_error(ErrnoMessage("Configure TCP socket", errno));
  return probe;
}

namespace {
// Binding experiment (2026-10-13): binds an unconnected IPv4 socket to an interface before use.
// "device": SO_BINDTODEVICE; "index": SO_BINDTOIFINDEX; "address": bind() to the interface's first
// IPv4 address (no interface binding); "none": unchanged. Returns "ok", "errno=<n>", "no-interface",
// "no-address" or "unsupported".
std::string BindSocket(int fd, const std::string &interfaceName, const std::string &method) {
  if (method == "none") return "ok";
  if (interfaceName.empty() || interfaceName.size() >= IFNAMSIZ) return "invalid-interface";
  int result;
  if (method == "device") {
    result = setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, interfaceName.c_str(),
                        static_cast<socklen_t>(interfaceName.size() + 1));
  } else if (method == "index") {
#ifdef SO_BINDTOIFINDEX
    const int index = static_cast<int>(if_nametoindex(interfaceName.c_str()));
    if (index == 0) return "no-interface";
    result = setsockopt(fd, SOL_SOCKET, SO_BINDTOIFINDEX, &index, sizeof(index));
#else
    return "unsupported";
#endif
  } else if (method == "address") {
    ifaddrs *list = nullptr;
    if (getifaddrs(&list) != 0) return "errno=" + std::to_string(errno);
    sockaddr_in local{};
    bool found = false;
    for (ifaddrs *item = list; item != nullptr && !found; item = item->ifa_next) {
      if (item->ifa_addr != nullptr && item->ifa_addr->sa_family == AF_INET && item->ifa_name != nullptr &&
          interfaceName == item->ifa_name) {
        local = *reinterpret_cast<sockaddr_in *>(item->ifa_addr);
        found = true;
      }
    }
    freeifaddrs(list);
    if (!found) return "no-address";
    local.sin_port = 0;
    result = bind(fd, reinterpret_cast<const sockaddr *>(&local), sizeof(local));
  } else {
    return "unsupported";
  }
  return result == 0 ? "ok" : "errno=" + std::to_string(errno);
}

int LocalPort(int fd) {
  sockaddr_in local{};
  socklen_t size = sizeof(local);
  return getsockname(fd, reinterpret_cast<sockaddr *>(&local), &size) == 0 ? ntohs(local.sin_port) : 0;
}
} // namespace

std::string Probe::Bind(const std::string &interfaceName, const std::string &method) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (ran_ || fd_ < 0) return "socket-unavailable";
  if (method == "none") return "unsupported";
  return BindSocket(fd_, interfaceName, method);
}

int Probe::Descriptor() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return ran_ ? -1 : fd_;
}

bool Probe::Settle(Outcome value) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (ran_ || outcome_ != Outcome::Pending || value == Outcome::Pending) return false;
  outcome_ = value;
  return true;
}

std::string Probe::Run() {
  int fd;
  Outcome outcome;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (ran_) throw std::logic_error("TCP probe already ran");
    ran_ = true;
    fd = fd_;
    fd_ = -1; // Run is now the sole owner and closes exactly once below.
    outcome = outcome_;
  }
  unsigned connectCalls = 0, sendCalls = 0;
  bool connected = false, echoed = false;
  int localPort = 0;
  std::string error;
  const bool allowed = outcome == Outcome::Protected || outcome == Outcome::Unprotected;
  if (fd < 0) {
    error = "TCP socket unavailable";
  } else if (!allowed) {
    // Pending or rejected protection: never call connect or send.
    error = outcome == Outcome::Pending ? "Protection unsettled; not connected" : "";
  } else {
    const auto deadline = Clock::now() + std::chrono::seconds(3);
    sockaddr_in destination{};
    destination.sin_family = AF_INET;
    destination.sin_addr.s_addr = htonl(address_);
    destination.sin_port = htons(port_);
    ++connectCalls;
    int result = connect(fd, reinterpret_cast<const sockaddr *>(&destination), sizeof(destination));
    sockaddr_in local{};
    socklen_t localSize = sizeof(local);
    if (getsockname(fd, reinterpret_cast<sockaddr *>(&local), &localSize) == 0 && local.sin_family == AF_INET)
      localPort = ntohs(local.sin_port);
    if (result == 0) {
      connected = true;
    } else if (errno != EINPROGRESS) {
      error = ErrnoMessage("TCP connect", errno);
    } else {
      const int ready = Wait(fd, POLLOUT, deadline, error);
      if (ready == 0) {
        error = "TCP connect deadline expired";
      } else if (ready > 0) {
        int code = 0;
        socklen_t size = sizeof(code);
        if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &code, &size) != 0) error = ErrnoMessage("TCP SO_ERROR", errno);
        else if (code != 0) error = ErrnoMessage("TCP connect", code);
        else connected = true;
      }
    }
    const std::string line = marker_ + "\n";
    size_t sent = 0;
    while (connected && error.empty() && sent < line.size()) {
      const int ready = Wait(fd, POLLOUT, deadline, error);
      if (ready == 0) { error = "TCP send deadline expired"; break; }
      if (ready < 0) break;
      ++sendCalls;
      const ssize_t count = send(fd, line.data() + sent, line.size() - sent, MSG_NOSIGNAL);
      if (count < 0) {
        if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
        error = ErrnoMessage("TCP send", errno);
        break;
      }
      sent += static_cast<size_t>(count);
    }
    std::array<char, 64> response{};
    size_t received = 0;
    while (connected && error.empty() && received < line.size()) {
      const int ready = Wait(fd, POLLIN, deadline, error);
      if (ready == 0) { error = "TCP echo deadline expired"; break; }
      if (ready < 0) break;
      const ssize_t count = recv(fd, response.data() + received, response.size() - received, 0);
      if (count < 0) {
        if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
        error = ErrnoMessage("TCP receive", errno);
        break;
      }
      if (count == 0) { error = "TCP peer closed before echo"; break; }
      received += static_cast<size_t>(count);
    }
    if (connected && error.empty()) {
      echoed = received == line.size() && std::memcmp(response.data(), line.data(), line.size()) == 0;
      if (!echoed) error = "Unexpected TCP echo";
    }
  }
  bool closed = true;
  if (fd >= 0 && close(fd) != 0) {
    closed = false; // Never retry: the number may already be reused.
    if (error.empty()) error = ErrnoMessage("Close TCP socket", errno);
  }
  std::ostringstream out;
  out << "{\"version\":1,\"outcome\":\"" << OutcomeName(outcome) << "\",\"localPort\":" << localPort
      << ",\"connectCalls\":" << connectCalls << ",\"sendCalls\":" << sendCalls
      << ",\"connected\":" << (connected ? "true" : "false") << ",\"echoed\":" << (echoed ? "true" : "false")
      << ",\"closed\":" << (closed ? "true" : "false") << ",\"error\":\"" << error.substr(0, 120) << "\"}";
  return out.str();
}

namespace {
bool SafeToken(const std::string &value, size_t maximum, const char *extra) {
  if (value.empty() || value.size() > maximum) return false;
  for (char c : value) {
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || std::strchr(extra, c)))
      return false;
  }
  return true;
}
std::string HttpResult(bool connected, size_t bytes, const std::string &status, const std::string &ip,
                       bool closed, const std::string &error) {
  std::ostringstream out;
  out << "{\"version\":1,\"connected\":" << (connected ? "true" : "false") << ",\"bytes\":" << bytes
      << ",\"status\":\"" << status << "\",\"ip\":\"" << ip << "\",\"closed\":" << (closed ? "true" : "false")
      << ",\"error\":\"" << error.substr(0, 120) << "\"}";
  return out.str();
}
} // namespace

std::string HttpGet(const std::string &address, int port, const std::string &host, const std::string &path) {
  // IPv4 or IPv6 literal; the unspecified address is refused for both.
  sockaddr_storage storage{};
  socklen_t length = 0;
  auto *v4 = reinterpret_cast<sockaddr_in *>(&storage);
  auto *v6 = reinterpret_cast<sockaddr_in6 *>(&storage);
  if (address.size() <= 15 && inet_pton(AF_INET, address.c_str(), &v4->sin_addr) == 1 && v4->sin_addr.s_addr != 0) {
    v4->sin_family = AF_INET;
    v4->sin_port = htons(static_cast<uint16_t>(port));
    length = sizeof(sockaddr_in);
  } else if (address.size() <= 45 && inet_pton(AF_INET6, address.c_str(), &v6->sin6_addr) == 1 &&
             !IN6_IS_ADDR_UNSPECIFIED(&v6->sin6_addr)) {
    v6->sin6_family = AF_INET6;
    v6->sin6_port = htons(static_cast<uint16_t>(port));
    length = sizeof(sockaddr_in6);
  }
  if (length == 0 || port < 1 || port > 65535 || !SafeToken(host, 64, ".-") || path.empty() || path[0] != '/' ||
      !SafeToken(path, 64, "/-_."))
    return HttpResult(false, 0, "", "", true, "Invalid HTTP probe input");
  const int fd = ::socket(storage.ss_family, SOCK_STREAM, 0);
  if (fd < 0) return HttpResult(false, 0, "", "", true, ErrnoMessage("Create HTTP socket", errno));
  std::string error;
  bool connected = false;
  const auto deadline = Clock::now() + std::chrono::seconds(5);
  const int flags = fcntl(fd, F_GETFL);
  const int descriptorFlags = fcntl(fd, F_GETFD);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0 ||
      descriptorFlags < 0 || fcntl(fd, F_SETFD, descriptorFlags | FD_CLOEXEC) < 0)
    error = ErrnoMessage("Configure HTTP socket", errno);
  if (error.empty()) {
    if (connect(fd, reinterpret_cast<const sockaddr *>(&storage), length) == 0) {
      connected = true;
    } else if (errno != EINPROGRESS) {
      error = ErrnoMessage("HTTP connect", errno);
    } else {
      const int ready = Wait(fd, POLLOUT, deadline, error);
      int code = 0;
      socklen_t size = sizeof(code);
      if (ready == 0) error = "HTTP connect deadline expired";
      else if (ready > 0 && getsockopt(fd, SOL_SOCKET, SO_ERROR, &code, &size) == 0 && code == 0) connected = true;
      else if (ready > 0) error = ErrnoMessage("HTTP connect", code ? code : errno);
    }
  }
  const std::string request = "GET " + path + " HTTP/1.1\r\nHost: " + host +
      "\r\nUser-Agent: proxypane-probe\r\nConnection: close\r\n\r\n";
  size_t sent = 0;
  while (connected && error.empty() && sent < request.size()) {
    const int ready = Wait(fd, POLLOUT, deadline, error);
    if (ready == 0) { error = "HTTP send deadline expired"; break; }
    if (ready < 0) break;
    const ssize_t count = send(fd, request.data() + sent, request.size() - sent, MSG_NOSIGNAL);
    if (count < 0) {
      if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
      error = ErrnoMessage("HTTP send", errno);
      break;
    }
    sent += static_cast<size_t>(count);
  }
  std::string response;
  std::array<char, 1024> buffer{};
  while (connected && error.empty() && response.size() < 4096) {
    const int ready = Wait(fd, POLLIN, deadline, error);
    if (ready == 0) { error = "HTTP receive deadline expired"; break; }
    if (ready < 0) break;
    const ssize_t count = recv(fd, buffer.data(), buffer.size(), 0);
    if (count < 0) {
      if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
      error = ErrnoMessage("HTTP receive", errno);
      break;
    }
    if (count == 0) break; // Connection: close ends the response.
    response.append(buffer.data(), static_cast<size_t>(count));
  }
  const bool closed = close(fd) == 0;
  std::string status = response.substr(0, response.find("\r\n"));
  if (!SafeToken(status, 40, " ./")) status.clear();
  std::string ip;
  const size_t at = response.find("\nip=");
  if (at != std::string::npos) {
    const size_t start = at + 4, end = response.find('\n', start);
    ip = response.substr(start, end == std::string::npos ? std::string::npos : end - start);
    in_addr v4{};
    in6_addr v6{};
    if (inet_pton(AF_INET, ip.c_str(), &v4) != 1 && inet_pton(AF_INET6, ip.c_str(), &v6) != 1) ip.clear();
  }
  if (connected && error.empty() && response.empty()) error = "HTTP empty response";
  return HttpResult(connected, response.size(), status, ip, closed, error);
}

std::string HttpDownload(const std::string &address, int port, const std::string &host, const std::string &path,
                         uint64_t maxBytes) {
  const auto started = Clock::now();
  const auto elapsedMs = [&started] {
    return std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - started).count();
  };
  bool connected = false, closed = true;
  uint64_t bytes = 0;
  int64_t firstByteMs = -1;
  std::string status, error;
  const auto result = [&] {
    std::ostringstream out;
    out << "{\"version\":1,\"connected\":" << (connected ? "true" : "false") << ",\"status\":\"" << status
        << "\",\"bytes\":" << bytes << ",\"firstByteMs\":" << firstByteMs << ",\"ms\":" << elapsedMs()
        << ",\"closed\":" << (closed ? "true" : "false") << ",\"error\":\"" << error.substr(0, 120) << "\"}";
    return out.str();
  };
  sockaddr_in destination{};
  destination.sin_family = AF_INET;
  destination.sin_port = htons(static_cast<uint16_t>(port));
  if (address.size() > 15 || inet_pton(AF_INET, address.c_str(), &destination.sin_addr) != 1 ||
      destination.sin_addr.s_addr == 0 || port < 1 || port > 65535 || !SafeToken(host, 64, ".-") || path.empty() ||
      path[0] != '/' || !SafeToken(path, 64, "/-_.?=") || maxBytes == 0 || maxBytes > (512ULL << 20)) {
    error = "Invalid HTTP download input";
    return result();
  }
  const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) {
    error = ErrnoMessage("Create HTTP socket", errno);
    return result();
  }
  // Bounded: 10 s to connect, 60 s for the whole transfer.
  const auto connectDeadline = Clock::now() + std::chrono::seconds(10);
  const auto deadline = Clock::now() + std::chrono::seconds(60);
  const int flags = fcntl(fd, F_GETFL);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) error = ErrnoMessage("Configure HTTP socket", errno);
  if (error.empty()) {
    if (connect(fd, reinterpret_cast<const sockaddr *>(&destination), sizeof(destination)) == 0) {
      connected = true;
    } else if (errno != EINPROGRESS) {
      error = ErrnoMessage("HTTP connect", errno);
    } else {
      const int ready = Wait(fd, POLLOUT, connectDeadline, error);
      int code = 0;
      socklen_t size = sizeof(code);
      if (ready == 0) error = "HTTP connect deadline expired";
      else if (ready > 0 && getsockopt(fd, SOL_SOCKET, SO_ERROR, &code, &size) == 0 && code == 0) connected = true;
      else if (ready > 0) error = ErrnoMessage("HTTP connect", code ? code : errno);
    }
  }
  const std::string request = "GET " + path + " HTTP/1.1\r\nHost: " + host +
      "\r\nUser-Agent: proxypane-probe\r\nConnection: close\r\n\r\n";
  size_t sent = 0;
  while (connected && error.empty() && sent < request.size()) {
    const int ready = Wait(fd, POLLOUT, deadline, error);
    if (ready == 0) { error = "HTTP send deadline expired"; break; }
    if (ready < 0) break;
    const ssize_t count = send(fd, request.data() + sent, request.size() - sent, MSG_NOSIGNAL);
    if (count < 0) {
      if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
      error = ErrnoMessage("HTTP send", errno);
      break;
    }
    sent += static_cast<size_t>(count);
  }
  // Headers are kept (bounded) to read the status; the body is only counted, never stored.
  std::string headers;
  bool body = false;
  std::array<char, 65536> buffer{};
  while (connected && error.empty() && bytes < maxBytes) {
    const int ready = Wait(fd, POLLIN, deadline, error);
    if (ready == 0) { error = "HTTP download deadline expired"; break; }
    if (ready < 0) break;
    const ssize_t count = recv(fd, buffer.data(), buffer.size(), 0);
    if (count < 0) {
      if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
      error = ErrnoMessage("HTTP receive", errno);
      break;
    }
    if (count == 0) break;
    if (firstByteMs < 0) firstByteMs = elapsedMs();
    if (body) {
      bytes += static_cast<uint64_t>(count);
      continue;
    }
    headers.append(buffer.data(), static_cast<size_t>(count));
    const size_t end = headers.find("\r\n\r\n");
    if (end != std::string::npos) {
      body = true;
      bytes += headers.size() - end - 4;
      headers.resize(end);
    } else if (headers.size() > 8192) {
      error = "HTTP headers too large";
    }
  }
  status = headers.substr(0, headers.find("\r\n"));
  if (!SafeToken(status, 40, " ./")) status.clear();
  if (fd >= 0 && close(fd) != 0) {
    closed = false;
    if (error.empty()) error = ErrnoMessage("Close HTTP socket", errno);
  }
  if (connected && error.empty() && !body) error = "HTTP response without body";
  return result();
}

std::string BoundUdpQuery(const std::string &address, int port, const std::string &name,
                          const std::string &interfaceName, const std::string &method) {
  const auto result = [](const std::string &bind, bool sent, bool received, int localPort, bool closed,
                         const std::string &error) {
    std::ostringstream out;
    out << "{\"version\":1,\"bind\":\"" << bind << "\",\"sent\":" << (sent ? "true" : "false")
        << ",\"received\":" << (received ? "true" : "false") << ",\"localPort\":" << localPort
        << ",\"closed\":" << (closed ? "true" : "false") << ",\"error\":\"" << error.substr(0, 80) << "\"}";
    return out.str();
  };
  in_addr parsed{};
  if (address.size() > 15 || inet_pton(AF_INET, address.c_str(), &parsed) != 1 || parsed.s_addr == 0 ||
      port < 1 || port > 65535 || !SafeToken(name, 63, ".-") || name.front() == '.' || name.back() == '.')
    return result("", false, false, 0, true, "Invalid UDP probe input");
  // DNS header: id, RD unless multicast DNS, one question; QNAME labels, QTYPE A, QCLASS IN.
  std::string query(12, '\0');
  const uint16_t id = static_cast<uint16_t>(std::chrono::steady_clock::now().time_since_epoch().count() & 0xffff);
  const bool multicast = IN_MULTICAST(ntohl(parsed.s_addr));
  query[0] = static_cast<char>(multicast ? 0 : id >> 8);
  query[1] = static_cast<char>(multicast ? 0 : id & 0xff);
  query[2] = multicast ? 0x00 : 0x01;
  query[5] = 0x01;
  size_t start = 0;
  while (start < name.size()) {
    size_t end = name.find('.', start);
    if (end == std::string::npos) end = name.size();
    if (end == start || end - start > 63) return result("", false, false, 0, true, "Invalid DNS label");
    query += static_cast<char>(end - start);
    query += name.substr(start, end - start);
    start = end + 1;
  }
  query += std::string("\0\0\x01\0\x01", 5);
  const int fd = ::socket(AF_INET, SOCK_DGRAM, 0);
  if (fd < 0) return result("", false, false, 0, true, ErrnoMessage("Create UDP socket", errno));
  std::string error;
  const int flags = fcntl(fd, F_GETFL);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) error = ErrnoMessage("Configure UDP socket", errno);
  const std::string bind = error.empty() ? BindSocket(fd, interfaceName, method) : "";
  if (error.empty() && bind != "ok") error = "bind refused";
  sockaddr_in destination{};
  destination.sin_family = AF_INET;
  destination.sin_addr = parsed;
  destination.sin_port = htons(static_cast<uint16_t>(port));
  bool sent = false, received = false;
  if (error.empty()) {
    const ssize_t count = sendto(fd, query.data(), query.size(), 0,
                                 reinterpret_cast<const sockaddr *>(&destination), sizeof(destination));
    if (count == static_cast<ssize_t>(query.size())) sent = true;
    else error = count < 0 ? ErrnoMessage("UDP send", errno) : "UDP short send";
  }
  const int localPort = LocalPort(fd);
  // 1.5 s: long enough for a resolver on the physical network, short enough to fit the TUN window.
  const auto deadline = Clock::now() + std::chrono::milliseconds(1500);
  std::array<unsigned char, 1500> response{};
  while (sent && error.empty() && !received) {
    const int ready = Wait(fd, POLLIN, deadline, error);
    if (ready == 0) { error = "UDP receive deadline expired"; break; }
    if (ready < 0) break;
    const ssize_t count = recv(fd, response.data(), response.size(), 0);
    if (count < 0) {
      if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
      error = ErrnoMessage("UDP receive", errno);
      break;
    }
    received = count >= 12;
  }
  const bool closed = close(fd) == 0;
  return result(bind, sent, received, localPort, closed, error);
}

std::string DnsQuery(const std::string &address, int port, const std::string &name) {
  const auto result = [](bool sent, bool received, bool idMatch, int rcode, int answers, size_t bytes,
                         bool closed, const std::string &error) {
    std::ostringstream out;
    out << "{\"version\":1,\"sent\":" << (sent ? "true" : "false") << ",\"received\":" << (received ? "true" : "false")
        << ",\"idMatch\":" << (idMatch ? "true" : "false") << ",\"rcode\":" << rcode << ",\"answers\":" << answers
        << ",\"bytes\":" << bytes << ",\"closed\":" << (closed ? "true" : "false") << ",\"error\":\""
        << error.substr(0, 120) << "\"}";
    return out.str();
  };
  in_addr parsed{};
  if (address.size() > 15 || inet_pton(AF_INET, address.c_str(), &parsed) != 1 || parsed.s_addr == 0 ||
      port < 1 || port > 65535 || !SafeToken(name, 63, ".-") || name.front() == '.' || name.back() == '.')
    return result(false, false, false, -1, 0, 0, true, "Invalid DNS probe input");
  // Header: random id, RD set, one question; then QNAME labels, QTYPE A, QCLASS IN.
  std::string query(12, '\0');
  const uint16_t id = static_cast<uint16_t>(std::chrono::steady_clock::now().time_since_epoch().count() & 0xffff);
  query[0] = static_cast<char>(id >> 8);
  query[1] = static_cast<char>(id & 0xff);
  query[2] = 0x01;
  query[5] = 0x01;
  size_t start = 0;
  while (start < name.size()) {
    size_t end = name.find('.', start);
    if (end == std::string::npos) end = name.size();
    if (end == start || end - start > 63) return result(false, false, false, -1, 0, 0, true, "Invalid DNS label");
    query += static_cast<char>(end - start);
    query += name.substr(start, end - start);
    start = end + 1;
  }
  query += std::string("\0\0\x01\0\x01", 5);
  const int fd = ::socket(AF_INET, SOCK_DGRAM, 0);
  if (fd < 0) return result(false, false, false, -1, 0, 0, true, ErrnoMessage("Create DNS socket", errno));
  std::string error;
  const int flags = fcntl(fd, F_GETFL);
  const int descriptorFlags = fcntl(fd, F_GETFD);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0 ||
      descriptorFlags < 0 || fcntl(fd, F_SETFD, descriptorFlags | FD_CLOEXEC) < 0)
    error = ErrnoMessage("Configure DNS socket", errno);
  sockaddr_in destination{};
  destination.sin_family = AF_INET;
  destination.sin_addr = parsed;
  destination.sin_port = htons(static_cast<uint16_t>(port));
  bool sent = false, received = false, idMatch = false;
  int rcode = -1, answers = 0;
  size_t bytes = 0;
  const auto deadline = Clock::now() + std::chrono::seconds(3);
  if (error.empty()) {
    const ssize_t count = sendto(fd, query.data(), query.size(), 0,
                                 reinterpret_cast<const sockaddr *>(&destination), sizeof(destination));
    if (count == static_cast<ssize_t>(query.size())) sent = true;
    else error = count < 0 ? ErrnoMessage("DNS send", errno) : "DNS short send";
  }
  std::array<unsigned char, 1500> response{};
  while (sent && error.empty() && !received) {
    const int ready = Wait(fd, POLLIN, deadline, error);
    if (ready == 0) { error = "DNS receive deadline expired"; break; }
    if (ready < 0) break;
    sockaddr_in peer{};
    socklen_t peerSize = sizeof(peer);
    const ssize_t count = recvfrom(fd, response.data(), response.size(), 0, reinterpret_cast<sockaddr *>(&peer), &peerSize);
    if (count < 0) {
      if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK) continue;
      error = ErrnoMessage("DNS receive", errno);
      break;
    }
    if (peer.sin_addr.s_addr != destination.sin_addr.s_addr || peer.sin_port != destination.sin_port) continue;
    received = true;
    bytes = static_cast<size_t>(count);
    if (count < 12) { error = "DNS response too short"; break; }
    idMatch = response[0] == static_cast<unsigned char>(id >> 8) && response[1] == static_cast<unsigned char>(id & 0xff);
    const bool isResponse = (response[2] & 0x80) != 0;
    rcode = response[3] & 0x0f;
    answers = (response[6] << 8) | response[7];
    if (!idMatch || !isResponse) error = "DNS response header mismatch";
  }
  const bool closed = close(fd) == 0;
  return result(sent, received, idMatch, rcode, answers, bytes, closed, error);
}

int UnusedDescriptor() {
  for (int fd = 1000; fd < 4096; ++fd) {
    if (fcntl(fd, F_GETFD) == -1 && errno == EBADF) return fd;
  }
  return -1;
}

std::string Resolve(const std::string &name) {
  const auto result = [](bool ok, int addresses, const std::string &first, int gai, long long ms,
                         const std::string &error) {
    std::ostringstream out;
    out << "{\"version\":1,\"ok\":" << (ok ? "true" : "false") << ",\"addresses\":" << addresses
        << ",\"first\":\"" << first << "\",\"gai\":" << gai << ",\"ms\":" << ms << ",\"error\":\""
        << error.substr(0, 120) << "\"}";
    return out.str();
  };
  if (!SafeToken(name, 63, ".-") || name.front() == '.' || name.back() == '.')
    return result(false, 0, "", 0, 0, "Invalid name");
  addrinfo hints{};
  hints.ai_family = AF_INET;
  hints.ai_socktype = SOCK_STREAM;
  addrinfo *list = nullptr;
  const auto started = std::chrono::steady_clock::now();
  const int code = getaddrinfo(name.c_str(), nullptr, &hints, &list);
  const long long ms = std::chrono::duration_cast<std::chrono::milliseconds>(
      std::chrono::steady_clock::now() - started).count();
  if (code != 0) return result(false, 0, "", code, ms, gai_strerror(code));
  int count = 0;
  char first[INET_ADDRSTRLEN] = {0};
  for (const addrinfo *entry = list; entry; entry = entry->ai_next) {
    if (entry->ai_family != AF_INET) continue;
    if (count++ == 0)
      inet_ntop(AF_INET, &reinterpret_cast<const sockaddr_in *>(entry->ai_addr)->sin_addr, first, sizeof(first));
  }
  freeaddrinfo(list);
  return result(count > 0, count, first, 0, ms, "");
}

} // namespace pp::tcp
