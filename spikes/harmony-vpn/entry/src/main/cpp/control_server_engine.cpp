#include "control_server_engine.h"

#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <fcntl.h>
#include <map>
#include <mutex>
#include <poll.h>
#include <sstream>
#include <stdexcept>
#include <sys/socket.h>
#include <sys/un.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace pp::control {
namespace {
using Clock = std::chrono::steady_clock;
constexpr auto kCloseGrace = std::chrono::seconds(1);
constexpr int kPollMs = 200;

std::string ErrnoMessage(const char *operation, int code) {
  return std::string(operation) + " errno=" + std::to_string(code);
}

bool Configure(int fd) {
  const int flags = fcntl(fd, F_GETFL);
  const int descriptorFlags = fcntl(fd, F_GETFD);
  return flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 &&
         descriptorFlags >= 0 && fcntl(fd, F_SETFD, descriptorFlags | FD_CLOEXEC) == 0;
}

// Kernel-recorded peer credentials; a client cannot choose them.
bool PeerCredentials(int fd, int64_t &pid, int64_t &uid) {
#if defined(__APPLE__)
  uid_t peerUid = 0;
  gid_t peerGid = 0;
  if (getpeereid(fd, &peerUid, &peerGid) != 0) return false;
  pid_t peerPid = -1;
  socklen_t size = sizeof(peerPid);
  if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peerPid, &size) != 0) peerPid = -1;
  pid = peerPid;
  uid = peerUid;
  return true;
#else
  struct ucred credentials {};
  socklen_t size = sizeof(credentials);
  if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &credentials, &size) != 0 || size != sizeof(credentials))
    return false;
  pid = credentials.pid;
  uid = credentials.uid;
  return true;
#endif
}

const char *ErrorFrame(const char *reason) {
  // Fixed transport-level error frames; protocol errors come from the caller.
  if (std::strcmp(reason, "frame too large") == 0) return "{\"v\":1,\"id\":0,\"ok\":false,\"error\":\"frame too large\"}\n";
  if (std::strcmp(reason, "identity rejected") == 0) return "{\"v\":1,\"id\":0,\"ok\":false,\"error\":\"identity rejected\"}\n";
  return "{\"v\":1,\"id\":0,\"ok\":false,\"error\":\"connection limit\"}\n";
}
} // namespace

struct Server::Impl {
  struct Client {
    int fd = -1;
    std::string input, output, closeReason;
    bool closing = false;
    Clock::time_point closeDeadline{};
  };

  std::string path;
  int64_t ownUid = -1;
  EventSink sink;
  int listener = -1, wakeRead = -1, wakeWrite = -1;
  std::thread worker;
  mutable std::mutex mutex; // Guards clients and counters below.
  std::map<uint32_t, Client> clients;
  uint32_t nextClient = 0;
  std::atomic<bool> stopping{false};
  std::mutex stopMutex;
  bool stopped = false;
  uint64_t accepted = 0, rejectedUid = 0, rejectedLimit = 0, frames = 0, oversize = 0, peerClosed = 0,
           serverClosed = 0, sendOverflow = 0, eventsDropped = 0, ioErrors = 0;

  void Wake() {
    const char byte = 1;
    if (write(wakeWrite, &byte, 1) < 0 && errno != EAGAIN) { /* Worker also polls on a timeout. */ }
  }
  void Emit(Event &&event) {
    if (!sink(std::move(event))) ++eventsDropped;
  }
  // Worker only. Closes and forgets the client; emits Closed after unlocking.
  // The reason is taken by value: callers may pass a string owned by the entry being erased.
  void Drop(std::unique_lock<std::mutex> &lock, uint32_t id, std::string reason, bool byServer) {
    auto found = clients.find(id);
    if (found == clients.end()) return;
    close(found->second.fd);
    clients.erase(found);
    if (byServer) ++serverClosed; else ++peerClosed;
    lock.unlock();
    Event event{Event::Kind::Closed, id, -1, -1, std::move(reason)};
    Emit(std::move(event));
    lock.lock();
  }
  void Accept(std::unique_lock<std::mutex> &lock) {
    while (true) {
      const int fd = accept(listener, nullptr, nullptr);
      if (fd < 0) {
        if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) ++ioErrors;
        return;
      }
      int64_t pid = -1, uid = -1;
      const bool known = Configure(fd) && PeerCredentials(fd, pid, uid);
      const char *reject = !known || uid != ownUid ? "identity rejected" :
                           clients.size() >= kMaxClients ? "connection limit" : nullptr;
      if (reject) {
        // Best-effort single error frame on a fresh socket, then close: the
        // server owns this descriptor and closes it itself.
        const char *frame = ErrorFrame(reject);
        (void)send(fd, frame, std::strlen(frame), 0);
        close(fd);
        if (std::strcmp(reject, "connection limit") == 0) ++rejectedLimit; else ++rejectedUid;
        lock.unlock();
        Event event{Event::Kind::Rejected, 0, pid, uid, reject};
        Emit(std::move(event));
        lock.lock();
        continue;
      }
      const uint32_t id = ++nextClient;
      clients[id].fd = fd;
      ++accepted;
      lock.unlock();
      Event event{Event::Kind::Accepted, id, pid, uid, ""};
      Emit(std::move(event));
      lock.lock();
    }
  }
  void Read(std::unique_lock<std::mutex> &lock, uint32_t id) {
    char buffer[1024];
    while (true) {
      auto found = clients.find(id);
      if (found == clients.end() || found->second.closing) return;
      const ssize_t count = recv(found->second.fd, buffer, sizeof(buffer), 0);
      if (count == 0) { Drop(lock, id, "peer closed", false); return; }
      if (count < 0) {
        if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return;
        ++ioErrors;
        Drop(lock, id, ErrnoMessage("recv", errno), false);
        return;
      }
      found->second.input.append(buffer, static_cast<size_t>(count));
      std::vector<std::string> lines;
      size_t end;
      while ((end = found->second.input.find('\n')) != std::string::npos) {
        lines.push_back(found->second.input.substr(0, end));
        found->second.input.erase(0, end + 1);
      }
      bool tooLarge = found->second.input.size() > kMaxFrame;
      for (const auto &line : lines) tooLarge = tooLarge || line.size() > kMaxFrame;
      if (tooLarge) {
        ++oversize;
        found->second.output += ErrorFrame("frame too large");
        found->second.closing = true;
        found->second.closeReason = "frame too large";
        found->second.closeDeadline = Clock::now() + kCloseGrace;
        return;
      }
      frames += lines.size();
      lock.unlock();
      for (auto &line : lines) {
        Event event{Event::Kind::Frame, id, -1, -1, std::move(line)};
        Emit(std::move(event));
      }
      lock.lock();
    }
  }
  void Flush(std::unique_lock<std::mutex> &lock, uint32_t id) {
    auto found = clients.find(id);
    if (found == clients.end()) return;
    auto &client = found->second;
    while (!client.output.empty()) {
      const ssize_t count = send(client.fd, client.output.data(), client.output.size(), MSG_NOSIGNAL);
      if (count < 0) {
        if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) break;
        ++ioErrors;
        Drop(lock, id, ErrnoMessage("send", errno), false);
        return;
      }
      client.output.erase(0, static_cast<size_t>(count));
    }
    if (client.closing && (client.output.empty() || Clock::now() >= client.closeDeadline))
      Drop(lock, id, client.closeReason, true);
  }
  void Run() {
    std::unique_lock<std::mutex> lock(mutex);
    while (!stopping) {
      std::vector<pollfd> fds{{listener, POLLIN, 0}, {wakeRead, POLLIN, 0}};
      std::vector<uint32_t> ids;
      for (auto &[id, client] : clients) {
        short events = client.closing ? 0 : POLLIN;
        if (!client.output.empty()) events |= POLLOUT;
        fds.push_back({client.fd, events, 0});
        ids.push_back(id);
      }
      lock.unlock();
      const int ready = poll(fds.data(), fds.size(), kPollMs);
      lock.lock();
      if (stopping) break;
      if (ready < 0) {
        if (errno != EINTR) ++ioErrors;
        continue;
      }
      if (fds[1].revents & POLLIN) {
        char drain[64];
        while (read(wakeRead, drain, sizeof(drain)) > 0) {}
      }
      if (fds[0].revents & POLLIN) Accept(lock);
      for (size_t i = 0; i < ids.size(); ++i) {
        const short revents = fds[i + 2].revents;
        if (revents & (POLLIN | POLLHUP | POLLERR)) Read(lock, ids[i]);
        if (revents & POLLNVAL) Drop(lock, ids[i], "invalid descriptor", false);
      }
      // Flush every client with pending output or a pending close, including
      // ones queued by Send/Close while the worker was polling.
      std::vector<uint32_t> all;
      for (auto &[id, client] : clients) all.push_back(id);
      for (uint32_t id : all) Flush(lock, id);
    }
    for (auto &[id, client] : clients) close(client.fd);
    clients.clear();
  }
};

Server::Server() : impl_(new Impl) {}
Server::~Server() { Stop(); }

std::shared_ptr<Server> Server::Start(const std::string &path, int64_t ownUid, EventSink sink) {
  sockaddr_un address{};
  if (path.empty() || path.size() >= sizeof(address.sun_path) || !sink) throw std::invalid_argument("Invalid control endpoint");
  auto server = std::shared_ptr<Server>(new Server);
  auto &s = *server->impl_;
  s.path = path;
  s.ownUid = ownUid;
  s.sink = std::move(sink);
  int pipeFds[2];
  if (pipe(pipeFds) != 0) throw std::runtime_error(ErrnoMessage("pipe", errno));
  s.wakeRead = pipeFds[0];
  s.wakeWrite = pipeFds[1];
  s.listener = socket(AF_UNIX, SOCK_STREAM, 0);
  if (s.listener < 0 || !Configure(s.listener) || !Configure(s.wakeRead) || !Configure(s.wakeWrite)) {
    const int code = errno;
    server->Stop();
    throw std::runtime_error(ErrnoMessage("create control socket", code));
  }
  // A leftover endpoint file is not a live server; replace it.
  unlink(path.c_str());
  address.sun_family = AF_UNIX;
  std::memcpy(address.sun_path, path.c_str(), path.size() + 1);
  if (bind(s.listener, reinterpret_cast<sockaddr *>(&address), sizeof(address)) != 0 ||
      listen(s.listener, static_cast<int>(kMaxClients)) != 0) {
    const int code = errno;
    server->Stop();
    throw std::runtime_error(ErrnoMessage("bind/listen control socket", code));
  }
  try {
    s.worker = std::thread([&s] { s.Run(); });
  } catch (...) {
    server->Stop();
    throw std::runtime_error("Cannot start control worker");
  }
  return server;
}

bool Server::Send(uint32_t client, const std::string &frame) {
  auto &s = *impl_;
  {
    std::lock_guard<std::mutex> lock(s.mutex);
    auto found = s.clients.find(client);
    if (s.stopping || found == s.clients.end() || found->second.closing) return false;
    if (found->second.output.size() + frame.size() + 1 > kMaxPendingOutput) {
      ++s.sendOverflow;
      found->second.closing = true;
      found->second.closeReason = "output overflow";
      found->second.closeDeadline = Clock::now(); // Close without flushing a partial backlog.
      s.Wake();
      return false;
    }
    found->second.output += frame;
    found->second.output += '\n';
  }
  s.Wake();
  return true;
}

bool Server::Close(uint32_t client, const std::string &reason) {
  auto &s = *impl_;
  {
    std::lock_guard<std::mutex> lock(s.mutex);
    auto found = s.clients.find(client);
    if (s.stopping || found == s.clients.end() || found->second.closing) return false;
    found->second.closing = true;
    found->second.closeReason = reason.substr(0, 80);
    found->second.closeDeadline = Clock::now() + kCloseGrace;
  }
  s.Wake();
  return true;
}

void Server::Stop() {
  auto &s = *impl_;
  std::lock_guard<std::mutex> stop(s.stopMutex);
  if (s.stopped) return;
  s.stopping = true;
  if (s.wakeWrite >= 0) s.Wake();
  if (s.worker.joinable()) s.worker.join();
  for (int *fd : {&s.listener, &s.wakeRead, &s.wakeWrite}) {
    if (*fd >= 0) close(*fd);
    *fd = -1;
  }
  if (!s.path.empty()) unlink(s.path.c_str());
  s.stopped = true;
}

std::string Server::Stats() const {
  const auto &s = *impl_;
  std::lock_guard<std::mutex> lock(s.mutex);
  std::ostringstream out;
  out << "{\"version\":1,\"clients\":" << s.clients.size() << ",\"accepted\":" << s.accepted
      << ",\"rejectedUid\":" << s.rejectedUid << ",\"rejectedLimit\":" << s.rejectedLimit
      << ",\"frames\":" << s.frames << ",\"oversize\":" << s.oversize << ",\"peerClosed\":" << s.peerClosed
      << ",\"serverClosed\":" << s.serverClosed << ",\"sendOverflow\":" << s.sendOverflow
      << ",\"eventsDropped\":" << s.eventsDropped << ",\"ioErrors\":" << s.ioErrors
      << ",\"stopped\":" << (s.stopped ? "true" : "false") << "}";
  return out.str();
}

} // namespace pp::control
