#include "control_server_engine.h"

#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <deque>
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
  if (std::strcmp(reason, "frame too large") == 0) return "{\"v\":2,\"id\":0,\"ok\":false,\"error\":\"frame too large\"}\n";
  if (std::strcmp(reason, "identity rejected") == 0) return "{\"v\":2,\"id\":0,\"ok\":false,\"error\":\"identity rejected\"}\n";
  return "{\"v\":2,\"id\":0,\"ok\":false,\"error\":\"connection limit\"}\n";
}
} // namespace

struct Server::Impl {
  struct Client {
    int fd = -1;
    std::string input, output, closeReason;
    bool closing = false;
    bool acceptedDelivered = false;
    size_t queued = 0; // Frames given to the sink and not yet Delivered().
    Clock::time_point closeDeadline{};
  };

  std::string path;
  int64_t ownUid = -1;
  EventSink sink;
  int listener = -1, wakeRead = -1, wakeWrite = -1;
  std::thread worker;
  mutable std::mutex mutex; // Guards clients, counters and the wake descriptors.
  std::map<uint32_t, Client> clients;
  std::deque<Event> pendingClosed;
  uint32_t nextClient = 0;
  std::atomic<bool> stopping{false};
  std::mutex stopMutex;
  std::atomic<bool> stopped{false};
  uint64_t accepted = 0, rejectedUid = 0, rejectedLimit = 0, frames = 0, oversize = 0, peerClosed = 0,
           serverClosed = 0, sendOverflow = 0, eventsDropped = 0, ioErrors = 0, readPauses = 0;

  // Caller holds `mutex`; Stop() closes the wake pipe under the same lock, so a
  // late Send/Close/Delivered can never write into a closed or reused descriptor.
  void WakeLocked() {
    const char byte = 1;
    if (wakeWrite >= 0 && write(wakeWrite, &byte, 1) < 0 && errno != EAGAIN) { /* Worker also polls on a timeout. */ }
  }
  static bool Readable(const Client &client) {
    return !client.closing && client.queued < kMaxQueuedFrames && client.input.size() <= kMaxRequestFrame;
  }
  // Worker only. Hands one event to the sink with the lock released.
  bool Deliver(std::unique_lock<std::mutex> &lock, Event &&event) {
    lock.unlock();
    const bool ok = sink(std::move(event));
    lock.lock();
    if (!ok) ++eventsDropped;
    return ok;
  }
  // Worker only. Closes and forgets the client; emits Closed after unlocking
  // if Accepted was delivered, queueing it on backpressure.
  // The reason is taken by value: callers may pass a string owned by the entry being erased.
  void Drop(std::unique_lock<std::mutex> &lock, uint32_t id, std::string reason, bool byServer) {
    auto found = clients.find(id);
    if (found == clients.end()) return;
    const bool notifyClosed = found->second.acceptedDelivered;
    close(found->second.fd);
    clients.erase(found);
    if (byServer) ++serverClosed; else ++peerClosed;
    if (!notifyClosed) return;
    const std::string savedReason = reason;
    if (!Deliver(lock, Event{Event::Kind::Closed, id, -1, -1, std::move(reason)})) {
      pendingClosed.push_back(Event{Event::Kind::Closed, id, -1, -1, savedReason});
    }
  }
  void FlushPendingClosed(std::unique_lock<std::mutex> &lock) {
    while (!pendingClosed.empty() && !stopping) {
      Event ev = pendingClosed.front();
      if (!Deliver(lock, Event{ev.kind, ev.client, ev.peerPid, ev.peerUid, ev.data})) break;
      pendingClosed.pop_front();
    }
  }
  void RejectOversize(Client &client) {
    ++oversize;
    client.output += ErrorFrame("frame too large");
    client.closing = true;
    client.closeReason = "frame too large";
    client.closeDeadline = Clock::now() + kCloseGrace;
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
        (void)send(fd, frame, std::strlen(frame), MSG_NOSIGNAL);
        close(fd);
        if (std::strcmp(reject, "connection limit") == 0) ++rejectedLimit; else ++rejectedUid;
        Deliver(lock, Event{Event::Kind::Rejected, 0, pid, uid, reject});
        continue;
      }
      const uint32_t id = ++nextClient;
      clients[id].fd = fd;
      ++accepted;
      // A client the protocol layer never heard of would have every frame ignored.
      if (Deliver(lock, Event{Event::Kind::Accepted, id, pid, uid, ""})) {
        auto it = clients.find(id);
        if (it != clients.end()) it->second.acceptedDelivered = true;
      } else {
        Drop(lock, id, "event queue full", true);
      }
    }
  }
  // Worker only. Emits complete lines while the client is below the queue cap.
  // Returns false once the client is gone or closing.
  bool Pump(std::unique_lock<std::mutex> &lock, uint32_t id) {
    while (true) {
      auto found = clients.find(id);
      if (found == clients.end() || found->second.closing) return false;
      auto &client = found->second;
      const size_t end = client.input.find('\n');
      if (end == std::string::npos ? client.input.size() > kMaxRequestFrame : end > kMaxRequestFrame) {
        RejectOversize(client);
        return false;
      }
      if (end == std::string::npos) return true;
      if (client.queued >= kMaxQueuedFrames) return true;
      std::string line = client.input.substr(0, end);
      client.input.erase(0, end + 1);
      if (++client.queued == kMaxQueuedFrames) ++readPauses; // Reading pauses until Delivered().
      ++frames;
      if (!Deliver(lock, Event{Event::Kind::Frame, id, -1, -1, std::move(line)})) {
        Drop(lock, id, "event queue full", true);
        return false;
      }
    }
  }
  void Read(std::unique_lock<std::mutex> &lock, uint32_t id) {
    char buffer[1024];
    while (true) {
      auto found = clients.find(id);
      if (found == clients.end() || !Readable(found->second)) return;
      const ssize_t count = recv(found->second.fd, buffer, sizeof(buffer), 0);
      if (count == 0) { Drop(lock, id, "peer closed", false); return; }
      if (count < 0) {
        if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return;
        ++ioErrors;
        Drop(lock, id, ErrnoMessage("recv", errno), false);
        return;
      }
      found->second.input.append(buffer, static_cast<size_t>(count));
      if (!Pump(lock, id)) return;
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
      FlushPendingClosed(lock);
      if (stopping) break;
      const short listenerEvents = pendingClosed.empty() ? POLLIN : 0;
      std::vector<pollfd> fds{{listener, listenerEvents, 0}, {wakeRead, POLLIN, 0}};
      std::vector<uint32_t> ids;
      for (auto &[id, client] : clients) {
        short events = Readable(client) ? POLLIN : 0;
        if (!client.output.empty()) events |= POLLOUT;
        fds.push_back({client.fd, events, 0});
        ids.push_back(id);
      }
      const int timeoutMs = pendingClosed.empty() ? kPollMs : 20;
      lock.unlock();
      const int ready = poll(fds.data(), fds.size(), timeoutMs);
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
      if (pendingClosed.empty() && (fds[0].revents & POLLIN)) Accept(lock);
      for (size_t i = 0; i < ids.size(); ++i) {
        const short revents = fds[i + 2].revents;
        if (revents & POLLNVAL) { Drop(lock, ids[i], "invalid descriptor", false); continue; }
        if (revents & (POLLIN | POLLHUP | POLLERR)) Read(lock, ids[i]);
        // Hang-up or error on a client that is not being read (paused or closing):
        // the peer cannot take replies any more, so drop it instead of spinning on poll.
        if ((revents & (POLLHUP | POLLERR)) && clients.count(ids[i]))
          Drop(lock, ids[i], revents & POLLERR ? "socket error" : "peer closed", false);
      }
      // Resume clients whose queue drained (Delivered) with complete lines
      // already buffered, then flush output and pending closes, including
      // work queued by Send/Close while the worker was polling.
      std::vector<uint32_t> all;
      for (auto &[id, client] : clients) all.push_back(id);
      for (uint32_t id : all) Pump(lock, id);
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
  std::lock_guard<std::mutex> lock(s.mutex);
  auto found = s.clients.find(client);
  if (s.stopping || found == s.clients.end() || found->second.closing) return false;
  if (frame.size() > kMaxResponseFrame || found->second.output.size() + frame.size() + 1 > kMaxPendingOutput) {
    ++s.sendOverflow;
    found->second.closing = true;
    found->second.closeReason = "output overflow";
    found->second.closeDeadline = Clock::now(); // Close without flushing a partial backlog.
    s.WakeLocked();
    return false;
  }
  found->second.output += frame;
  found->second.output += '\n';
  s.WakeLocked();
  return true;
}

bool Server::Close(uint32_t client, const std::string &reason) {
  auto &s = *impl_;
  std::lock_guard<std::mutex> lock(s.mutex);
  auto found = s.clients.find(client);
  if (s.stopping || found == s.clients.end() || found->second.closing) return false;
  found->second.closing = true;
  found->second.closeReason = reason.substr(0, 80);
  found->second.closeDeadline = Clock::now() + kCloseGrace;
  s.WakeLocked();
  return true;
}

void Server::Delivered(uint32_t client) {
  auto &s = *impl_;
  std::lock_guard<std::mutex> lock(s.mutex);
  auto found = s.clients.find(client);
  if (s.stopping || found == s.clients.end() || found->second.queued == 0) return;
  --found->second.queued;
  s.WakeLocked();
}

void Server::Stop() {
  auto &s = *impl_;
  std::lock_guard<std::mutex> stop(s.stopMutex);
  if (s.stopped.load()) return;
  s.stopping = true;
  {
    std::lock_guard<std::mutex> lock(s.mutex);
    s.WakeLocked();
  }
  if (s.worker.joinable()) s.worker.join();
  {
    std::lock_guard<std::mutex> lock(s.mutex);
    for (int *fd : {&s.listener, &s.wakeRead, &s.wakeWrite}) {
      if (*fd >= 0) close(*fd);
      *fd = -1;
    }
  }
  if (!s.path.empty()) unlink(s.path.c_str());
  s.stopped.store(true);
}

std::string Server::Stats() const {
  const auto &s = *impl_;
  std::lock_guard<std::mutex> lock(s.mutex);
  std::ostringstream out;
  out << "{\"version\":2,\"clients\":" << s.clients.size() << ",\"accepted\":" << s.accepted
      << ",\"rejectedUid\":" << s.rejectedUid << ",\"rejectedLimit\":" << s.rejectedLimit
      << ",\"frames\":" << s.frames << ",\"oversize\":" << s.oversize << ",\"peerClosed\":" << s.peerClosed
      << ",\"serverClosed\":" << s.serverClosed << ",\"sendOverflow\":" << s.sendOverflow
      << ",\"eventsDropped\":" << s.eventsDropped << ",\"ioErrors\":" << s.ioErrors
      << ",\"readPauses\":" << s.readPauses << ",\"stopped\":" << (s.stopped.load() ? "true" : "false") << "}";
  return out.str();
}

} // namespace pp::control
