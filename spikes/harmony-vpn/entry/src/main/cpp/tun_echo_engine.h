#pragma once

#include <cstdint>
#include <memory>
#include <string>

namespace pp::tun {

// A bounded test engine. The caller retains the borrowed TUN until Stop returns.
class Session {
public:
  // A nonzero watch port counts IPv4 TCP packets to that destination port (any
  // address) and records their source ports. They are never answered or forwarded.
  static std::shared_ptr<Session> Start(int borrowedFd, const std::string &marker, uint16_t watchPort = 0);
  ~Session();
  Session(const Session &) = delete;
  Session &operator=(const Session &) = delete;

  std::string Snapshot() const;
  std::string WatchSnapshot() const; // JSON v1: packets, syn, sourcePorts (at most 8).
  bool Released() const;
  void Cancel(); // No join or close; safe before allocating asynchronous work.
  void Stop();   // Blocking join: invoke only from a Native worker.

private:
  struct Impl;
  Session(const std::string &marker, uint16_t watchPort);
  std::unique_ptr<Impl> impl_;
};

// UI-process test traffic to the reserved address, not an external UDP service.
// Call only from a Native worker after the local TUN echo engine is ready.
std::string SendFixture(const std::string &marker);

} // namespace pp::tun
