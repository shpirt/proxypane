#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <string>

namespace pp::control {

// Transport-only control server on an app-private AF_UNIX stream socket.
// One worker thread owns the listening socket, the wake descriptor and every
// accepted connection; other threads refer to connections only by client id.
// The peer is identified from kernel credentials at accept; frames are
// newline-delimited and bounded. Protocol handling stays with the caller.
struct Event {
  enum class Kind { Accepted, Frame, Closed, Rejected };
  Kind kind;
  uint32_t client = 0;
  int64_t peerPid = -1;
  int64_t peerUid = -1;
  std::string data; // Frame: one line without '\n'; Closed/Rejected: reason.
};

// Called on the worker thread; returns false if the event could not be queued.
using EventSink = std::function<bool(Event &&)>;

constexpr size_t kMaxFrame = 2048;
constexpr size_t kMaxClients = 4;
constexpr size_t kMaxPendingOutput = 64 * 1024;

class Server {
public:
  // Replaces a stale endpoint file, binds and starts the worker. Throws on failure.
  static std::shared_ptr<Server> Start(const std::string &path, int64_t ownUid, EventSink sink);
  ~Server();
  Server(const Server &) = delete;
  Server &operator=(const Server &) = delete;

  // Queues one frame (a trailing '\n' is added). False if the client is
  // unknown, closing, or the output bound would be exceeded (it is then closed).
  bool Send(uint32_t client, const std::string &frame);
  // Closes the client after its queued output is flushed (bounded to 1 s).
  bool Close(uint32_t client, const std::string &reason);
  // Stops accepting, closes every connection and the listener, unlinks the
  // endpoint and joins the worker. Blocking and idempotent; never call it on
  // the worker thread.
  void Stop();
  std::string Stats() const;

private:
  struct Impl;
  Server();
  std::unique_ptr<Impl> impl_;
};

} // namespace pp::control
