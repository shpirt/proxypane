// Host tests for the AF_UNIX control transport: identity, framing, bounded
// output, per-client request backpressure, queue-failure close, server-side
// close and stop cleanup. They exercise real host sockets, not the target
// sandbox or HarmonyOS peer credentials.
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
  std::atomic<bool> refuseFrames{false};
  std::atomic<bool> refuseClosed{false};
  bool Push(Event &&event) {
    if (refuse || (refuseFrames && event.kind == Event::Kind::Frame) ||
        (refuseClosed && event.kind == Event::Kind::Closed)) return false;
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
  size_t Count(Event::Kind kind) {
    std::lock_guard<std::mutex> lock(mutex);
    size_t n = 0;
    for (const auto &e : items) n += e.kind == kind;
    return n;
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
static long Stat(const std::string &stats, const std::string &name) {
  const size_t at = stats.find("\"" + name + "\":");
  Check(at != std::string::npos, "stat present");
  return std::stol(stats.substr(at + name.size() + 3));
}
static void Pause(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }
// Reads one line of up to `limit` bytes with a bulk reader (large replies).
static std::string ReadBig(int fd, size_t limit) {
  std::string data;
  const auto deadline = Clock::now() + std::chrono::seconds(3);
  char buffer[65536];
  while (Clock::now() < deadline && data.find('\n') == std::string::npos && data.size() <= limit) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 100) <= 0) continue;
    const ssize_t count = recv(fd, buffer, sizeof(buffer), 0);
    if (count <= 0) break;
    data.append(buffer, static_cast<size_t>(count));
  }
  const size_t end = data.find('\n');
  return end == std::string::npos ? "<incomplete>" : data.substr(0, end);
}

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
    SendAll(big, std::string(pp::control::kMaxRequestFrame + 10, 'x'));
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
    for (int i = 0; i < 4000 && !refused; ++i) refused = !server->Send(slowAccepted.client, chunk);
    Check(refused, "output bound enforced");
    Check(events.Next(Event::Kind::Closed, "overflow closed").data == "output overflow", "overflow closes client");
    close(slow);

    // A refused Accepted event closes the client: it is never kept unannounced.
    events.refuse = true;
    const int dropped = Connect(path);
    Check(ReadLine(dropped) == "<eof>", "client closed when its accept event cannot be queued");
    Check(!Has(server->Stats(), "\"eventsDropped\":0"), "refused event counted");
    events.refuse = false;
    close(dropped);
    Pause(300);
    std::cout << "PASS: output bound and refused-accept close\n";

    // Backpressure: without Delivered() only kMaxQueuedFrames frames reach the
    // sink; the rest stay in the socket, in order, until the queue drains.
    const int burst = Connect(path);
    const auto burstAccepted = events.Next(Event::Kind::Accepted, "accept burst");
    std::string many;
    for (int i = 0; i < 20; ++i) many += "{\"n\":" + std::to_string(i) + "}\n";
    SendAll(burst, many);
    Pause(300);
    Check(events.Count(Event::Kind::Frame) == pp::control::kMaxQueuedFrames, "queue cap bounds undelivered frames");
    for (int i = 0; i < 20; ++i) {
      const auto frame = events.Next(Event::Kind::Frame, "burst frame");
      Check(frame.data == "{\"n\":" + std::to_string(i) + "}", "burst frames arrive in order");
      server->Delivered(burstAccepted.client);
    }
    Check(Has(server->Stats(), "\"readPauses\":"), "read pause reported");
    // Backpressure reaches the sender: a client that floods without being
    // delivered fills the kernel buffer and gets EAGAIN instead of losing frames.
    const int flags = fcntl(burst, F_GETFL);
    Check(fcntl(burst, F_SETFL, flags | O_NONBLOCK) == 0, "nonblocking flooder");
    const long droppedBefore = Stat(server->Stats(), "eventsDropped");
    const std::string small = "{\"m\":\"x\"}\n";
    size_t written = 0;
    bool blocked = false;
    for (int i = 0; i < 200000 && !blocked; ++i) {
      const ssize_t count = send(burst, small.data(), small.size(), 0);
      if (count < 0) blocked = errno == EAGAIN || errno == EWOULDBLOCK; else written += static_cast<size_t>(count);
    }
    Check(blocked, "flooding client is blocked by the kernel buffer");
    Pause(300);
    Check(events.Count(Event::Kind::Frame) == pp::control::kMaxQueuedFrames, "flood still bounded by queue cap");
    Check(Stat(server->Stats(), "eventsDropped") == droppedBefore, "no frame dropped under flood");
    std::cout << "PASS: per-client queue cap pauses reading (" << written << " bytes held by the kernel)\n";
    // Hang-up while paused: the client is dropped either at once (POLLHUP, as on
    // Linux) or after its already-sent frames drain (EOF, as on macOS); never wedged.
    close(burst);
    bool hungUp = false;
    size_t drained = 0;
    const auto hangDeadline = Clock::now() + std::chrono::seconds(10);
    while (!hungUp && Clock::now() < hangDeadline) {
      std::unique_lock<std::mutex> lock(events.mutex);
      bool frame = false;
      for (auto it = events.items.begin(); it != events.items.end(); ++it) {
        if (it->kind == Event::Kind::Closed && it->client == burstAccepted.client) { hungUp = true; break; }
        if (it->kind == Event::Kind::Frame) { events.items.erase(it); frame = true; break; }
      }
      if (frame) {
        lock.unlock();
        ++drained;
        server->Delivered(burstAccepted.client);
      } else if (!hungUp) {
        events.changed.wait_for(lock, std::chrono::milliseconds(50));
      }
    }
    Check(hungUp, "paused hang-up drops client");
    Check(drained <= written / small.size(), "no more frames than were sent");
    {
      std::lock_guard<std::mutex> lock(events.mutex);
      events.items.clear();
    }
    std::cout << "PASS: hang-up of a paused client\n";

    // A refused Frame event closes the client instead of silently losing a request.
    const int lost = Connect(path);
    const auto lostAccepted = events.Next(Event::Kind::Accepted, "accept lost");
    events.refuseFrames = true;
    SendAll(lost, "{\"m\":\"stop\"}\n");
    Check(ReadLine(lost) == "<eof>", "client closed when a frame cannot be queued");
    events.refuseFrames = false;
    const auto lostClosed = events.Next(Event::Kind::Closed, "queue-full closed");
    Check(lostClosed.client == lostAccepted.client && lostClosed.data == "event queue full", "queue-full reason");
    close(lost);

    // Undelivered Closed events are queued and pause accept until flushed.
    const int c1 = Connect(path);
    const auto a1 = events.Next(Event::Kind::Accepted, "accept c1");
    events.refuseClosed = true;
    close(c1);
    Pause(60);
    Check(events.Count(Event::Kind::Closed) == 0, "closed event queued while sink refuses");
    const int c2 = Connect(path);
    Pause(60);
    Check(events.Count(Event::Kind::Accepted) == 0, "accept paused while closed event pending");
    events.refuseClosed = false;
    const auto c1Closed = events.Next(Event::Kind::Closed, "queued closed delivered");
    Check(c1Closed.client == a1.client && c1Closed.data == "peer closed", "queued closed matches");
    const auto a2 = events.Next(Event::Kind::Accepted, "accept resumed after closed flushed");
    close(c2);
    Check(events.Next(Event::Kind::Closed, "c2 closed").client == a2.client, "c2 closed");
    std::cout << "PASS: undelivered Closed queued and accept paused until flushed\n";

    // Size limits: a request of exactly the cap passes; a large reply is delivered intact.
    const int sized = Connect(path);
    const auto sizedAccepted = events.Next(Event::Kind::Accepted, "accept sized");
    SendAll(sized, std::string(pp::control::kMaxRequestFrame, 'r') + "\n");
    Check(events.Next(Event::Kind::Frame, "max request").data.size() == pp::control::kMaxRequestFrame, "request at cap accepted");
    server->Delivered(sizedAccepted.client);
    const std::string reply(200 * 1024, 'z');
    Check(server->Send(sizedAccepted.client, reply) && ReadBig(sized, pp::control::kMaxResponseFrame) == reply,
          "200 KiB reply delivered intact");
    Check(!server->Send(sizedAccepted.client, std::string(pp::control::kMaxResponseFrame + 1, 'z')),
          "reply above the frame cap refused");
    close(sized);
    events.Next(Event::Kind::Closed, "sized closed");
    std::cout << "PASS: request cap, large reply and oversize reply refusal\n";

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
  {
    // Concurrent Stats() + Stop() must not race on the stopped flag.
    Events events;
    auto server = Server::Start(path, static_cast<int64_t>(getuid()), [&](Event &&e) { return events.Push(std::move(e)); });
    std::atomic<bool> done{false};
    std::thread reader([&]() {
      while (!done.load()) {
        const std::string s = server->Stats();
        Check(Has(s, "\"stopped\":"), "stats includes stopped field");
      }
    });
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
    server->Stop();
    done.store(true);
    reader.join();
    Check(Has(server->Stats(), "\"stopped\":true"), "stopped reported after concurrent stop");
  }
  Check(OpenDescriptors() == before, "no descriptors leak after concurrent stats/stop");
  std::cout << "PASS: concurrent Stats() and Stop() do not race\n";
  rmdir(templ);
  std::cout << "PASS: wrong-uid peer rejected before any frame\n";
  std::cout << "Host AF_UNIX only; no HarmonyOS sandbox, SO_PEERCRED or ArkTS scheduling claim.\n";
}
