// Host loopback tests for the TCP probe gate and socket ownership. They do not
// exercise platform protect, VPN routing or the target network stack.
#include "tcp_probe_engine.h"

#include <arpa/inet.h>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <iostream>
#include <netinet/in.h>
#include <poll.h>
#include <set>
#include <stdexcept>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <vector>
#include <unistd.h>

using pp::tcp::Probe;
static const std::string marker = "01234567-89ab-cdef-0123-456789abcdef";
static void Check(bool condition, const char *message) {
  if (!condition) { std::cerr << "FAIL: " << message << '\n'; std::exit(1); }
}
static bool Has(const std::string &text, const std::string &field) { return text.find(field) != std::string::npos; }
static std::set<int> OpenDescriptors() {
  std::set<int> result;
  for (int fd = 0; fd < 255; ++fd) if (fcntl(fd, F_GETFD) != -1) result.insert(fd);
  return result;
}

// Loopback listener; replies with the received line or a fixed wrong reply.
struct Server {
  int fd = -1;
  int port = 0;
  std::atomic<int> accepted{0};
  std::atomic<bool> stop{false};
  bool corrupt;
  std::thread thread;
  explicit Server(bool corruptReply = false) : corrupt(corruptReply) {
    fd = socket(AF_INET, SOCK_STREAM, 0);
    Check(fd >= 0, "create listener");
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    Check(bind(fd, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == 0 && listen(fd, 4) == 0, "listen");
    socklen_t size = sizeof(address);
    Check(getsockname(fd, reinterpret_cast<sockaddr *>(&address), &size) == 0, "listener port");
    port = ntohs(address.sin_port);
    thread = std::thread([this] {
      while (!stop) {
        pollfd p{fd, POLLIN, 0};
        if (poll(&p, 1, 50) != 1) continue;
        const int client = accept(fd, nullptr, nullptr);
        if (client < 0) continue;
        ++accepted;
        char buffer[64];
        size_t total = 0;
        while (total < 37) {
          pollfd c{client, POLLIN, 0};
          if (poll(&c, 1, 1000) != 1) break;
          const ssize_t count = recv(client, buffer + total, sizeof(buffer) - total, 0);
          if (count <= 0) break;
          total += static_cast<size_t>(count);
        }
        if (corrupt && total > 0) buffer[0] = buffer[0] == 'x' ? 'y' : 'x';
        if (total > 0) send(client, buffer, total, 0);
        close(client);
      }
    });
  }
  ~Server() { stop = true; thread.join(); close(fd); }
};

int main() {
  const auto before = OpenDescriptors();
  for (const auto &input : {std::make_tuple(std::string("1.2.3"), 80, marker),
                            std::make_tuple(std::string("0.0.0.0"), 80, marker),
                            std::make_tuple(std::string("::1"), 80, marker),
                            std::make_tuple(std::string("127.0.0.1"), 0, marker),
                            std::make_tuple(std::string("127.0.0.1"), 65536, marker),
                            std::make_tuple(std::string("127.0.0.1"), 80, std::string("01234567-89AB-cdef-0123-456789abcdef"))}) {
    bool rejected = false;
    try { Probe::Prepare(std::get<0>(input), std::get<1>(input), std::get<2>(input)); }
    catch (const std::invalid_argument &) { rejected = true; }
    Check(rejected, "invalid prepare input rejected");
  }
  Check(OpenDescriptors() == before, "rejected inputs allocate no descriptors");
  std::cout << "PASS: invalid address, port and marker rejected without descriptors\n";

  {
    Server server;
    auto probe = Probe::Prepare("127.0.0.1", server.port, marker);
    const int fd = probe->Descriptor();
    Check(fd >= 0, "prepared socket has a descriptor");
    const int statusFlags = fcntl(fd, F_GETFL);
    const int descriptorFlags = fcntl(fd, F_GETFD);
    Check(statusFlags >= 0 && (statusFlags & O_NONBLOCK), "prepared socket is nonblocking");
    Check(descriptorFlags >= 0 && (descriptorFlags & FD_CLOEXEC), "prepared socket is close-on-exec");
    Check(!probe->Settle(Probe::Outcome::Pending), "pending is not a settlement");
    Check(probe->Settle(Probe::Outcome::Unprotected), "first settlement accepted");
    Check(!probe->Settle(Probe::Outcome::Protected), "second settlement rejected");
    const auto result = probe->Run();
    Check(Has(result, "\"connectCalls\":1") && Has(result, "\"connected\":true") && Has(result, "\"echoed\":true") &&
          Has(result, "\"closed\":true") && Has(result, "\"error\":\"\"") && !Has(result, "\"localPort\":0,"),
          "allowed probe connects, echoes exactly and closes");
    Check(probe->Descriptor() == -1 && fcntl(fd, F_GETFD) == -1 && errno == EBADF, "run closes the owned socket");
    Check(server.accepted == 1, "server observed exactly one connection");
    bool threw = false;
    try { probe->Run(); } catch (const std::logic_error &) { threw = true; }
    Check(threw && !probe->Settle(Probe::Outcome::Rejected), "run is single-use and closes settlement");
  }
  Check(OpenDescriptors() == before, "allowed run leaves no descriptors");
  std::cout << "PASS: settled loopback connect, exact echo, single use and close\n";

  for (const auto outcome : {Probe::Outcome::Rejected, Probe::Outcome::Pending}) {
    Server server;
    auto probe = Probe::Prepare("127.0.0.1", server.port, marker);
    const int fd = probe->Descriptor();
    if (outcome != Probe::Outcome::Pending) Check(probe->Settle(outcome), "settle rejected");
    const auto result = probe->Run();
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    Check(Has(result, "\"connectCalls\":0") && Has(result, "\"sendCalls\":0") && Has(result, "\"connected\":false") &&
          Has(result, "\"closed\":true") && server.accepted == 0, "rejected or unsettled probe never connects");
    Check(fcntl(fd, F_GETFD) == -1 && errno == EBADF, "unconnected socket closed");
    Check(outcome == Probe::Outcome::Rejected ? Has(result, "\"error\":\"\"") : Has(result, "unsettled"),
          "pending is reported distinctly from rejection");
  }
  std::cout << "PASS: rejected and unsettled protection close without connect\n";

  {
    int fd;
    {
      auto probe = Probe::Prepare("127.0.0.1", 9, marker);
      fd = probe->Descriptor();
    }
    Check(fcntl(fd, F_GETFD) == -1 && errno == EBADF, "destruction closes an unrun socket");
  }
  {
    // A just-closed loopback listener port refuses the connection promptly.
    int unused = -1;
    {
      Server temporary;
      unused = temporary.port;
    }
    auto probe = Probe::Prepare("127.0.0.1", unused, marker);
    probe->Settle(Probe::Outcome::Protected);
    const auto result = probe->Run();
    Check(Has(result, "\"connected\":false") && Has(result, "TCP connect") && Has(result, "\"closed\":true") &&
          Has(result, "\"outcome\":\"protected\""), "refused connect is failure and closes");
    Server wrong(true);
    auto corrupt = Probe::Prepare("127.0.0.1", wrong.port, marker);
    corrupt->Settle(Probe::Outcome::Protected);
    const auto mismatch = corrupt->Run();
    Check(Has(mismatch, "\"connected\":true") && Has(mismatch, "\"echoed\":false") &&
          Has(mismatch, "Unexpected TCP echo"), "wrong echo is not success");
  }
  Check(OpenDescriptors() == before, "failure paths leave no descriptors");
  std::cout << "PASS: destruction, refused connect and wrong echo\n";

  {
    // EOF on the client can arrive before the server closes its listening socket.
    std::vector<std::thread> servers;
    const auto serve = [&servers](const std::string &body) {
      const int listener = socket(AF_INET, SOCK_STREAM, 0);
      Check(listener >= 0, "create trace listener");
      sockaddr_in address{};
      address.sin_family = AF_INET;
      address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
      Check(bind(listener, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == 0 &&
            listen(listener, 1) == 0, "trace listen");
      socklen_t size = sizeof(address);
      Check(getsockname(listener, reinterpret_cast<sockaddr *>(&address), &size) == 0, "trace listener port");
      servers.emplace_back([listener, body] {
        const int client = accept(listener, nullptr, nullptr);
        Check(client >= 0, "trace accept");
        char request[512];
        const ssize_t got = recv(client, request, sizeof(request), 0);
        const std::string text(request, got > 0 ? static_cast<size_t>(got) : 0);
        const std::string reply = text.rfind("GET /cdn-cgi/trace HTTP/1.1\r\nHost: one.example\r\n", 0) == 0 ?
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n" + body : "HTTP/1.1 400 Bad Request\r\n\r\n";
        send(client, reply.data(), reply.size(), 0);
        close(client);
        close(listener);
      });
      return static_cast<int>(ntohs(address.sin_port));
    };
    auto result = pp::tcp::HttpGet("127.0.0.1", serve("fl=1\nip=203.0.113.5\nts=1\n"), "one.example", "/cdn-cgi/trace");
    Check(Has(result, "\"connected\":true") && Has(result, "\"status\":\"HTTP/1.1 200 OK\"") &&
          Has(result, "\"ip\":\"203.0.113.5\"") && Has(result, "\"closed\":true") && Has(result, "\"error\":\"\""),
          "trace response yields status and client address only");
    result = pp::tcp::HttpGet("127.0.0.1", serve("ip=\"><script>\n"), "one.example", "/cdn-cgi/trace");
    Check(Has(result, "\"ip\":\"\"") && !Has(result, "script"), "non-literal ip value is dropped");
    for (const auto &bad : {pp::tcp::HttpGet("1.2.3", 80, "one.example", "/x"),
                            pp::tcp::HttpGet("127.0.0.1", 80, "bad host", "/x"),
                            pp::tcp::HttpGet("127.0.0.1", 80, "one.example", "x\r\nInjected: 1")})
      Check(Has(bad, "Invalid HTTP probe input") && Has(bad, "\"connected\":false"), "invalid HTTP input rejected");
    for (auto &server : servers) server.join();
  }
  Check(OpenDescriptors() == before, "HTTP probe leaves no descriptors");
  std::cout << "PASS: HTTP trace probe status/ip extraction and input rejection\n";

  {
    // Fake UDP DNS server: echoes the id (or a wrong one) with QR set and one answer.
    // Joined before counting descriptors: the server closes its socket on its own thread.
    std::vector<std::thread> servers;
    const auto serve = [&servers](bool wrongId) {
      const int fd = socket(AF_INET, SOCK_DGRAM, 0);
      Check(fd >= 0, "create dns socket");
      sockaddr_in address{};
      address.sin_family = AF_INET;
      address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
      Check(bind(fd, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == 0, "dns bind");
      socklen_t size = sizeof(address);
      Check(getsockname(fd, reinterpret_cast<sockaddr *>(&address), &size) == 0, "dns port");
      servers.emplace_back([fd, wrongId] {
        unsigned char query[512];
        sockaddr_in peer{};
        socklen_t peerSize = sizeof(peer);
        const ssize_t got = recvfrom(fd, query, sizeof(query), 0, reinterpret_cast<sockaddr *>(&peer), &peerSize);
        if (got >= 12) {
          const bool shapeOk = query[2] == 0x01 && query[5] == 0x01 && got > 17 &&
              std::memcmp(query + 12, "\x07" "example\x03" "com\x00\x00\x01\x00\x01", 17) == 0;
          unsigned char reply[12] = {query[0], static_cast<unsigned char>(query[1] ^ (wrongId ? 0xff : 0)),
                                     0x81, static_cast<unsigned char>(shapeOk ? 0x80 : 0x81), 0, 1, 0, 1, 0, 0, 0, 0};
          sendto(fd, reply, sizeof(reply), 0, reinterpret_cast<sockaddr *>(&peer), peerSize);
        }
        close(fd);
      });
      return static_cast<int>(ntohs(address.sin_port));
    };
    auto result = pp::tcp::DnsQuery("127.0.0.1", serve(false), "example.com");
    Check(Has(result, "\"sent\":true") && Has(result, "\"received\":true") && Has(result, "\"idMatch\":true") &&
          Has(result, "\"rcode\":0") && Has(result, "\"answers\":1") && Has(result, "\"error\":\"\""),
          "well-formed A query answered with matching id");
    result = pp::tcp::DnsQuery("127.0.0.1", serve(true), "example.com");
    Check(Has(result, "\"idMatch\":false") && Has(result, "header mismatch"), "wrong id is not success");
    for (const auto &bad : {pp::tcp::DnsQuery("127.0.0.1", 53, "bad name"),
                            pp::tcp::DnsQuery("127.0.0.1", 53, ".example.com"),
                            pp::tcp::DnsQuery("1.2.3", 53, "example.com")})
      Check(Has(bad, "Invalid DNS probe input") && Has(bad, "\"sent\":false"), "invalid DNS input rejected");
    for (auto &server : servers) server.join();
  }
  Check(OpenDescriptors() == before, "DNS probe leaves no descriptors");
  std::cout << "PASS: DNS-over-UDP probe query shape, id check and input rejection\n";

  const int unused = pp::tcp::UnusedDescriptor();
  Check(unused >= 1000 && fcntl(unused, F_GETFD) == -1 && errno == EBADF, "unused descriptor is not open");
  std::cout << "PASS: unused descriptor observation\n";
  std::cout << "Host loopback only; no platform protect, VPN route or target network claim.\n";
}
