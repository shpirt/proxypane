#pragma once

#include <cstdint>
#include <memory>
#include <mutex>
#include <string>

namespace pp::tcp {

// One bounded IPv4 TCP attempt. The probe owns its socket from Prepare until
// Run (or destruction) closes it; Descriptor() only lends the number to the
// same-process platform protect call. Run connects only after an explicit
// Settle(Protected) or Settle(Unprotected); any other state closes unconnected.
class Probe {
public:
  enum class Outcome { Pending, Protected, Unprotected, Rejected };

  static std::shared_ptr<Probe> Prepare(const std::string &address, int port, const std::string &marker);
  ~Probe();
  Probe(const Probe &) = delete;
  Probe &operator=(const Probe &) = delete;

  int Descriptor() const;     // -1 once Run has started or the socket is closed.
  // Experiment: binds the unconnected socket before Run. method "device" (SO_BINDTODEVICE), "index"
  // (SO_BINDTOIFINDEX) or "address" (bind to the interface's IPv4 address). Returns "ok", "errno=<n>",
  // "no-interface", "no-address" or "unsupported".
  std::string Bind(const std::string &interfaceName, const std::string &method);
  bool Settle(Outcome value); // Exactly one transition from Pending.
  std::string Run();          // Blocking, once; invoke only from a Native worker.

private:
  Probe(uint32_t address, uint16_t port, std::string marker);
  const uint32_t address_;
  const uint16_t port_;
  const std::string marker_;
  mutable std::mutex mutex_;
  int fd_ = -1;
  Outcome outcome_ = Outcome::Pending;
  bool ran_ = false;
};

// Returns a descriptor number that was not open at observation time (for the
// invalid-descriptor protect control), or -1. The number may be reused later.
int UnusedDescriptor();

const char *OutcomeName(Probe::Outcome value);

// Blocking, bounded (5 s) HTTP/1.1 GET without protect: the caller's route
// decides the path. Returns JSON v1 {connected, bytes, status, ip, closed,
// error}; `ip` is the value of an "ip=" response line (Cloudflare trace
// format) if it is a plain IPv4/IPv6 literal, otherwise empty. The body itself
// is never returned.
std::string HttpGet(const std::string &address, int port, const std::string &host, const std::string &path);

// Blocking, bounded (10 s connect, 60 s total) IPv4 HTTP/1.1 GET that counts up to maxBytes of body
// without storing it, for throughput sampling. Returns JSON v1 {connected, status, bytes, firstByteMs,
// ms, closed, error}.
std::string HttpDownload(const std::string &address, int port, const std::string &host, const std::string &path,
                         uint64_t maxBytes);

// Blocking, bounded (3 s) DNS-over-UDP A query without protect: the caller's
// route decides the path. Returns JSON v1 {sent, received, idMatch, rcode,
// answers, bytes, closed, error}. Only the header is interpreted.
std::string DnsQuery(const std::string &address, int port, const std::string &name);

// Experiment: one IPv4 UDP DNS query (multicast DNS when the address is multicast) from a socket bound
// with method none|device|index|address (see Probe::Bind), without protect; 1.5 s receive bound.
// Returns JSON v1 {bind, sent, received, localPort, closed, error}; the response is not interpreted.
std::string BoundUdpQuery(const std::string &address, int port, const std::string &name,
                          const std::string &interfaceName, const std::string &method);

// Blocking system resolution (getaddrinfo, IPv4, no explicit server): the platform
// resolver decides where the query goes. Returns JSON v1 {ok, addresses, first, gai,
// ms, error}; `gai` is the getaddrinfo return code (0 on success).
std::string Resolve(const std::string &name);

} // namespace pp::tcp
