#include "tcp_probe_engine.h"

#include <arpa/inet.h>
#include <array>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <fcntl.h>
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
  in_addr parsed{};
  if (address.size() > 15 || inet_pton(AF_INET, address.c_str(), &parsed) != 1 || parsed.s_addr == 0 ||
      port < 1 || port > 65535 || !SafeToken(host, 64, ".-") || path.empty() || path[0] != '/' ||
      !SafeToken(path, 64, "/-_."))
    return HttpResult(false, 0, "", "", true, "Invalid HTTP probe input");
  const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) return HttpResult(false, 0, "", "", true, ErrnoMessage("Create HTTP socket", errno));
  std::string error;
  bool connected = false;
  const auto deadline = Clock::now() + std::chrono::seconds(5);
  const int flags = fcntl(fd, F_GETFL);
  const int descriptorFlags = fcntl(fd, F_GETFD);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0 ||
      descriptorFlags < 0 || fcntl(fd, F_SETFD, descriptorFlags | FD_CLOEXEC) < 0)
    error = ErrnoMessage("Configure HTTP socket", errno);
  sockaddr_in destination{};
  destination.sin_family = AF_INET;
  destination.sin_addr = parsed;
  destination.sin_port = htons(static_cast<uint16_t>(port));
  if (error.empty()) {
    if (connect(fd, reinterpret_cast<const sockaddr *>(&destination), sizeof(destination)) == 0) {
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

int UnusedDescriptor() {
  for (int fd = 1000; fd < 4096; ++fd) {
    if (fcntl(fd, F_GETFD) == -1 && errno == EBADF) return fd;
  }
  return -1;
}

} // namespace pp::tcp
