#pragma once

#include <memory>
#include <string>

namespace pp::tun {

// A bounded test engine. The caller retains the borrowed TUN until Stop returns.
class Session {
public:
  static std::shared_ptr<Session> Start(int borrowedFd, const std::string &marker);
  ~Session();
  Session(const Session &) = delete;
  Session &operator=(const Session &) = delete;

  std::string Snapshot() const;
  bool Released() const;
  void Cancel(); // No join or close; safe before allocating asynchronous work.
  void Stop();   // Blocking join: invoke only from a Native worker.

private:
  struct Impl;
  explicit Session(const std::string &marker);
  std::unique_ptr<Impl> impl_;
};

// UI-process test traffic to the reserved address, not an external UDP service.
// Call only from a Native worker after the local TUN echo engine is ready.
std::string SendFixture(const std::string &marker);

} // namespace pp::tun
