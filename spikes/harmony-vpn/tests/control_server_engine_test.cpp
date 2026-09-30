// Host tests for the AF_UNIX control transport: identity, framing, bounded
// output, server-side close and stop cleanup. They exercise real host sockets,
// not the target sandbox or HarmonyOS peer credentials.
#include "control_server_engine.h"

#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <fcntl.h>
#include <iostream>
#include <mutex>
#include <poll.h>
#include <set>
#include <string>
#include <sys/socket.h>
#include <sys/un.h>
#include <thread>
#include <unistd.h>

using pp::control::Event;
using pp::control::Server;
using Clock = std::chrono::steady_clock;

static void Check(bool condition, const char *message) {
  if (!condition) { std::cerr << "FAIL: " << message << '\n'; std::exit(1); }
}
static std::set<int> OpenDescriptors() {
  std::set<int> result;
  for (int fd = 0; fd < 255; ++fd) if (fcntl(fd, F_GETFD) != -1) result.insert(fd);
  return result;
}

struct Events {
  std::mutex mutex;
  std::condition_variable changed;
  std::deque<Event> items;
  std::atomic<bool> refuse{false};
  bool Push(Event &&event) {
    if (refuse) return false;
    std::lock_guard<std::mutex> lock(mutex);
    items.push_back(std::move(event));
    changed.notify_all();
    return true;
  }
  Event Next(Event::Kind kind, const char *what) {
    std::unique_lock<std::mutex> lock(mutex);
    const auto deadline = Clock::now() + std::chrono::seconds(3);
    while (true) {
      for (auto it = items.begin(); it != items.end(); ++it) {
        if (it->kind == kind) { Event event = std::move(*it); items.erase(it); return event; }
      }
      if (changed.wait_until(lock, deadline) == std::cv_status::timeout) Check(false, what);
    }
  }
};

static int Connect(const std::string &path) {
  const int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  sockaddr_un address{};
  address.sun_family = AF_UNIX;
  std::strncpy(address.sun_path, path.c_str(), sizeof(address.sun_path) - 1);
  Check(fd >= 0 && connect(fd, reinterpret_cast<sockaddr *>(&address), sizeof(address)) == 0, "client connect");
  return fd;
}
static void SendAll(int fd, const std::string &text) {
  Check(send(fd, text.data(), text.size(), 0) == static_cast<ssize_t>(text.size()), "client send");
}
// Reads until '\n' or EOF within the deadline; returns the line or "<eof>".
static std::string ReadLine(int fd) {
  std::string line;
  const auto deadline = Clock::now() + std::chrono::seconds(3);
  char c;
  while (Clock::now() < deadline) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 100) <= 0) continue;
    const ssize_t count = recv(fd, &c, 1, 0);
    if (count == 0) return line.empty() ? "<eof>" : line;
    if (count < 0) return "<error>";
    if (c == '\n') return line;
    line += c;
  }
  return "<timeout>";
}
static bool Has(const std::string &text, const std::string &part) { return text.find(part) != std::string::npos; }

int main() {
  char templ[] = "/tmp/ppctl-XXXXXX";
  Check(mkdtemp(templ) != nullptr, "temp dir");
  const std::string path = std::string(templ) + "/control.sock";
  const auto before = OpenDescriptors();
  {
    // A stale endpoint file is replaced, not trusted.
    const int stale = open(path.c_str(), O_CREAT | O_WRONLY, 0600);
    close(stale);
    Events events;
    auto server = Server::Start(path, getuid(), [&](Event &&e) { return events.Push(std::move(e)); });
    const int client = Connect(path);
    const auto accepted = events.Next(Event::Kind::Accepted, "accept event");
    Check(accepted.peerUid == static_cast<int64_t>(getuid()) && accepted.peerPid == getpid(),
          "peer credentials come from the kernel");
    // Two frames in one write plus a split frame (sticky and partial packets).
    SendAll(client, "{\"a\":1}\n{\"b\":2}\n{\"c\"");
    SendAll(client, ":3}\n");
    Check(events.Next(Event::Kind::Frame, "frame 1").data == "{\"a\":1}", "first frame intact");
    Check(events.Next(Event::Kind::Frame, "frame 2").data == "{\"b\":2}", "second frame intact");
    Check(events.Next(Event::Kind::Frame, "frame 3").data == "{\"c\":3}", "split frame reassembled");
    Check(server->Send(accepted.client, "{\"reply\":1}") && ReadLine(client) == "{\"reply\":1}", "reply delivered");
    Check(!server->Send(9999, "x"), "unknown client refused");
    // Server-side close after a reply: the client reads the reply, then EOF.
    Check(server->Send(accepted.client, "{\"bye\":1}") && server->Close(accepted.client, "test close"),
          "close accepted");
    Check(ReadLine(client) == "{\"bye\":1}" && ReadLine(client) == "<eof>", "reply flushed before server close");
    const auto closed = events.Next(Event::Kind::Closed, "closed event");
    Check(closed.client == accepted.client && closed.data == "test close", "close reason reported");
    Check(!server->Send(accepted.client, "late"), "closed client refuses sends");
    close(client);
    std::cout << "PASS: kernel identity, framing, reply and server-side close\n";

    // Oversize frame: transport-level error then close by the server.
    const int big = Connect(path);
    const auto bigAccepted = events.Next(Event::Kind::Accepted, "accept big");
    SendAll(big, std::string(pp::control::kMaxFrame + 10, 'x'));
    Check(Has(ReadLine(big), "frame too large") && ReadLine(big) == "<eof>", "oversize frame rejected and closed");
    Check(events.Next(Event::Kind::Closed, "oversize closed").client == bigAccepted.client, "oversize close event");
    close(big);

    // Peer close is reported as such.
    const int peer = Connect(path);
    const auto peerAccepted = events.Next(Event::Kind::Accepted, "accept peer");
    close(peer);
    const auto peerClosed = events.Next(Event::Kind::Closed, "peer closed");
    Check(peerClosed.client == peerAccepted.client && peerClosed.data == "peer closed", "peer close reason");

    // Connection limit: the fifth client gets an error and is closed.
    int held[pp::control::kMaxClients];
    for (auto &fd : held) { fd = Connect(path); events.Next(Event::Kind::Accepted, "accept held"); }
    const int extra = Connect(path);
    Check(Has(ReadLine(extra), "connection limit") && ReadLine(extra) == "<eof>", "limit rejection closes");
    Check(events.Next(Event::Kind::Rejected, "limit rejected").data == "connection limit", "limit event");
    close(extra);
    for (int fd : held) close(fd);
    for (size_t i = 0; i < pp::control::kMaxClients; ++i) events.Next(Event::Kind::Closed, "held closed");
    std::cout << "PASS: oversize frame, peer close and connection limit\n";

    // Output bound: a client that never reads is closed, not buffered forever.
    const int slow = Connect(path);
    const auto slowAccepted = events.Next(Event::Kind::Accepted, "accept slow");
    const std::string chunk(1000, 'y');
    bool refused = false;
    for (int i = 0; i < 1000 && !refused; ++i) refused = !server->Send(slowAccepted.client, chunk);
    Check(refused, "output bound enforced");
    Check(events.Next(Event::Kind::Closed, "overflow closed").data == "output overflow", "overflow closes client");
    close(slow);

    // Dropped events are counted, not blocking.
    events.refuse = true;
    const int dropped = Connect(path);
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    Check(Has(server->Stats(), "\"eventsDropped\":1"), "refused event counted");
    events.refuse = false;
    close(dropped);
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    std::cout << "PASS: output bound and dropped-event accounting\n";

    // Stop with a live client: everything closed, endpoint removed.
    const int live = Connect(path);
    events.Next(Event::Kind::Accepted, "accept live");
    server->Stop();
    server->Stop();
    Check(ReadLine(live) == "<eof>", "stop closes live clients");
    Check(access(path.c_str(), F_OK) != 0, "stop removes endpoint file");
    Check(Has(server->Stats(), "\"stopped\":true"), "stop reported");
    close(live);
  }
  Check(OpenDescriptors() == before, "no descriptors leak across start/stop");
  std::cout << "PASS: stop closes clients, removes endpoint, leaks nothing\n";

  {
    // Identity: a server expecting another uid rejects this process.
    Events events;
    auto server = Server::Start(path, static_cast<int64_t>(getuid()) + 1, [&](Event &&e) { return events.Push(std::move(e)); });
    const int client = Connect(path);
    Check(Has(ReadLine(client), "identity rejected") && ReadLine(client) == "<eof>", "wrong uid rejected and closed");
    const auto rejected = events.Next(Event::Kind::Rejected, "uid rejected");
    Check(rejected.data == "identity rejected" && rejected.peerUid == static_cast<int64_t>(getuid()), "rejection names peer");
    Check(Has(server->Stats(), "\"accepted\":0"), "no connection accepted");
    close(client);
    server->Stop();
  }
  Check(OpenDescriptors() == before, "no descriptors leak after rejection");
  rmdir(templ);
  std::cout << "PASS: wrong-uid peer rejected before any frame\n";
  std::cout << "Host AF_UNIX only; no HarmonyOS sandbox, SO_PEERCRED or ArkTS scheduling claim.\n";
}
