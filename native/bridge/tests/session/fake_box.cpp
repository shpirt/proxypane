// Host stand-in for libppsingbox.so (pp-box-2), built as a shared library so the real sing-box
// core_adapter.cpp links against it. Ownership mirrors the Go sessionOwner
// (native/cores/sing-box/session_owner.go.fixture): a decode failure leaves the owner available;
// a failure after creation, or a failed Close, leaves it uncertain and every later Close fails.
// Core threads are simulated by FakeBoxDial (a plain thread calling the installed protect callback).
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <chrono>
#include <thread>
#include "libppsingbox.h" // Generated from the pp-box-2 declarations in config/cores.json.

namespace {
enum StartMode { kStartOk = 0, kStartDecodeFails = 1, kStartFailsUncertain = 2 };
enum CloseMode { kCloseOk = 0, kCloseFails = 1, kCloseJoinsDials = 2 };

// Leaked: dial threads may still run while the test process exits.
struct Fake {
    std::mutex access;        // instanceAccess in the Go wrapper.
    std::mutex mutex;         // Controls and counters.
    std::condition_variable gateOpened;
    std::condition_variable dialSettled;
    pp_box_protect_fn protect = nullptr;
    pp_box_log_fn log = nullptr;
    bool running = false, uncertain = false;
    int startMode = kStartOk, closeMode = kCloseOk, dialsDuringStart = 0, dialFd = -1;
    bool gate = false;
    bool probeGate = false;
    bool paused = false;
    std::string selectedNode = "direct-a";
    std::string clashMode = "Rule";
    int starts = 0, closes = 0, setCallbacks = 0, lastTunFd = -1, networkResets = 0, pauses = 0, wakes = 0;
    std::string lastConfig, lastWorkDir, startDialResults, lastLocalDns;
    uint32_t nextDial = 0;
    std::map<uint32_t, int32_t> dials; // INT32_MIN while the dial still waits.
};
Fake &State()
{
    static Fake *fake = new Fake;
    return *fake;
}
int32_t Fail(char *buffer, int32_t length, const char *message)
{
    if (buffer && length > 0) {
        std::strncpy(buffer, message, static_cast<size_t>(length) - 1);
        buffer[length - 1] = 0;
    }
    return -1;
}
int32_t CallProtect(int32_t fd)
{
    pp_box_protect_fn protect;
    {
        std::lock_guard<std::mutex> lock(State().mutex);
        protect = State().protect;
    }
    return protect ? protect(fd) : -1;
}
} // namespace

extern "C" {
void PpBoxSetCallbacks(pp_box_protect_fn protect, pp_box_log_fn logFn)
{
    std::lock_guard<std::mutex> lock(State().mutex);
    State().protect = protect;
    State().log = logFn;
    ++State().setCallbacks;
}

int64_t PpBoxMetric(int32_t kind) { return kind == 0 ? 0 : -1; }

int32_t PpBoxStart(int32_t tunFd, char *config, char *workDir, char *errBuf, int32_t errLen)
{
    auto &s = State();
    std::lock_guard<std::mutex> access(s.access);
    int mode, dials, dialFd;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        ++s.starts;
        s.lastTunFd = tunFd;
        s.lastConfig = config ? config : "";
        s.lastWorkDir = workDir ? workDir : "";
        if (s.running || s.uncertain) return Fail(errBuf, errLen, "instance already running");
        if (tunFd < 0 || !config || !workDir) return Fail(errBuf, errLen, "invalid start arguments");
        mode = s.startMode;
        dials = s.dialsDuringStart;
        dialFd = s.dialFd;
        if (mode == kStartDecodeFails) return Fail(errBuf, errLen, "decode config: injected");
        s.uncertain = true; // As the Go owner does before New.
    }
    std::string results;
    for (int i = 0; i < dials; ++i) results += (i ? "," : "") + std::to_string(CallProtect(dialFd));
    std::unique_lock<std::mutex> lock(s.mutex);
    s.startDialResults = results;
    s.gateOpened.wait(lock, [&] { return !s.gate; });
    if (mode == kStartFailsUncertain) return Fail(errBuf, errLen, "start: injected failure password=test_value");
    pp_box_log_fn logFn = s.log;
    s.running = true;
    s.uncertain = false;
    lock.unlock();
    if (logFn) {
        logFn(4, "fake-box started password=secret123");
        logFn(3, "connect https://u:p@example.com/path?token=abc");
        logFn(5, "WARN is part of a debug message");
        logFn(6, "trace detail");
        logFn(2, "failed");
        logFn(1, "fatal event");
        logFn(0, "panic event");
        logFn(-1, "unsupported input");
        logFn(7, "unsupported input");
    }
    return 0;
}

int32_t PpBoxClose(char *errBuf, int32_t errLen)
{
    auto &s = State();
    std::lock_guard<std::mutex> access(s.access);
    std::unique_lock<std::mutex> lock(s.mutex);
    ++s.closes;
    if (s.uncertain) return Fail(errBuf, errLen, "cleanup unconfirmed; process teardown required");
    if (!s.running) return 0;
    s.uncertain = true;
    s.probeGate = false;
    s.gateOpened.notify_all();
    if (s.closeMode == kCloseFails) return Fail(errBuf, errLen, "close: injected failure password=test_value");
    if (s.closeMode == kCloseJoinsDials) {
        // Like the real core: close joins its dialers, and a dialer returns only when protection
        // settles or the bridge rejects it. Closing the core before the queue would hang here.
        const bool joined = s.dialSettled.wait_for(lock, std::chrono::seconds(2), [&s] {
            for (const auto &dial : s.dials) {
                if (dial.second == INT32_MIN) return false;
            }
            return true;
        });
        if (!joined) return Fail(errBuf, errLen, "close: dials still wait for protection");
    }
    s.running = false;
    s.uncertain = false;
    return 0;
}

int32_t PpBoxListGroups(int32_t offset, int32_t limit, char *outBuf, int32_t outLen, char *errBuf, int32_t errLen)
{
    if (offset < 0 || limit < 1 || limit > 32 || !outBuf || outLen < 128) {
        return Fail(errBuf, errLen, "invalid_argument");
    }
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.running || s.uncertain) return Fail(errBuf, errLen, "not_running");
    const std::string g0 = std::string("{\"id\":\"proxy\",\"type\":\"selector\",\"selectable\":true,\"selected\":\"") +
        s.selectedNode + "\",\"members\":[{\"id\":\"auto\",\"type\":\"urltest\",\"delayMs\":null}," +
        "{\"id\":\"direct-a\",\"type\":\"direct\",\"delayMs\":15},{\"id\":\"direct-b\",\"type\":\"direct\",\"delayMs\":null}," +
        "{\"id\":\"block-out\",\"type\":\"block\",\"delayMs\":null}]}";
    const std::string g1 = "{\"id\":\"auto\",\"type\":\"urltest\",\"selectable\":false,\"selected\":\"direct-a\","
        "\"members\":[{\"id\":\"direct-a\",\"type\":\"direct\",\"delayMs\":15},{\"id\":\"direct-b\",\"type\":\"direct\",\"delayMs\":null}]}";
    std::string groups = "[";
    int count = 0;
    if (offset == 0) {
        groups += g0;
        count++;
        if (limit >= 2) {
            groups += "," + g1;
            count++;
        }
    } else if (offset == 1) {
        groups += g1;
        count++;
    }
    groups += "]";
    const int nextOffset = (offset > 2 ? 2 : offset) + count;
    const bool hasMore = nextOffset < 2;
    const std::string out = std::string("{\"version\":1,\"total\":2,\"offset\":") + std::to_string(offset) +
        ",\"hasMore\":" + (hasMore ? "true" : "false") + ",\"nextOffset\":" + std::to_string(nextOffset) +
        ",\"groups\":" + groups + "}";
    if (static_cast<int32_t>(out.size()) >= outLen) return Fail(errBuf, errLen, "output_too_large");
    std::memcpy(outBuf, out.c_str(), out.size() + 1);
    return 0;
}

int32_t PpBoxSelectNode(char *groupId, char *nodeId, char *errBuf, int32_t errLen)
{
    if (!groupId || !nodeId || !groupId[0] || !nodeId[0]) return Fail(errBuf, errLen, "invalid_argument");
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.running || s.uncertain) return Fail(errBuf, errLen, "not_running");
    const std::string gid(groupId), nid(nodeId);
    if (gid == "auto") return Fail(errBuf, errLen, "group_not_selectable");
    if (gid != "proxy") return Fail(errBuf, errLen, "group_not_found");
    if (nid != "auto" && nid != "direct-a" && nid != "direct-b" && nid != "block-out") {
        return Fail(errBuf, errLen, "node_not_found");
    }
    s.selectedNode = nid;
    return 0;
}

int32_t PpBoxConnections(char *, char *outBuf, int32_t outLen, char *, int32_t)
{
    snprintf(outBuf, outLen, R"({"cursor":"00000000-0000-0000-0000-000000000001","next":-1,"records":[]})");
    return 0;
}

int32_t PpBoxProbe(char *reqJson, char *outBuf, int32_t outLen, char *errBuf, int32_t errLen)
{
    if (!reqJson || !outBuf || outLen < 128) return Fail(errBuf, errLen, "invalid_argument");
    auto &s = State();
    std::unique_lock<std::mutex> lock(s.mutex);
    if (!s.running || s.uncertain) return Fail(errBuf, errLen, "not_running");
    if (s.probeGate) {
        s.gateOpened.wait(lock, [&] { return !s.probeGate || !s.running; });
        return Fail(errBuf, errLen, "cancelled");
    }
    const std::string out = "{\"version\":1,\"results\":[{\"id\":\"direct-a\",\"ok\":true,\"delayMs\":24},"
        "{\"id\":\"block-out\",\"ok\":false,\"delayMs\":null,\"errorCode\":\"unsupported_outbound\"}]}";
    if (static_cast<int32_t>(out.size()) >= outLen) return Fail(errBuf, errLen, "output_too_large");
    std::memcpy(outBuf, out.c_str(), out.size() + 1);
    return 0;
}

int32_t PpBoxCheckConfig(char *config, char *workDir, char *errBuf, int32_t errLen)
{
    if (!config || !config[0] || !workDir || !workDir[0]) return Fail(errBuf, errLen, "invalid_argument");
    const std::string cfg(config);
    if (cfg.find("__fake_bad_config__") != std::string::npos) {
        return Fail(errBuf, errLen, "check config: https://[2001:db8::1]/sub/placeholder");
    }
    return 0;
}

int32_t PpBoxGetMode(char *outBuf, int32_t outLen, char *errBuf, int32_t errLen)
{
    if (!outBuf || outLen < 64) return Fail(errBuf, errLen, "invalid_argument");
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.running || s.uncertain) return Fail(errBuf, errLen, "not_running");
    const std::string out = std::string("{\"version\":1,\"current\":\"") + s.clashMode +
        "\",\"modes\":[\"Rule\",\"Global\",\"Direct\"]}";
    if (static_cast<int32_t>(out.size()) >= outLen) return Fail(errBuf, errLen, "output_too_large");
    std::memcpy(outBuf, out.c_str(), out.size() + 1);
    return 0;
}

int32_t PpBoxSetMode(char *mode, char *errBuf, int32_t errLen)
{
    if (!mode || !mode[0]) return Fail(errBuf, errLen, "invalid_argument");
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.running || s.uncertain) return Fail(errBuf, errLen, "not_running");
    std::string req(mode);
    std::string lower = req;
    for (char &ch : lower) {
        if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
    }
    if (lower == "rule") s.clashMode = "Rule";
    else if (lower == "global") s.clashMode = "Global";
    else if (lower == "direct") s.clashMode = "Direct";
    else return Fail(errBuf, errLen, "mode_not_found");
    return 0;
}

int32_t PpBoxResetNetwork(char *errBuf, int32_t errLen)
{
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.running || s.uncertain) return Fail(errBuf, errLen, "not_running");
    ++s.networkResets;
    return 0;
}

int32_t PpBoxSetLocalDns(char *serversJson, char *errBuf, int32_t errLen)
{
    if (serversJson == nullptr || serversJson[0] != '[') {
        return Fail(errBuf, errLen, "decode local dns: accessToken=placeholder");
    }
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    s.lastLocalDns = serversJson;
    return 0;
}

int32_t PpBoxPause(char *errBuf, int32_t errLen)
{
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.running || s.uncertain) return Fail(errBuf, errLen, "not_running");
    s.paused = true;
    ++s.pauses;
    return 0;
}

int32_t PpBoxWake(char *errBuf, int32_t errLen)
{
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.running || s.uncertain) return Fail(errBuf, errLen, "not_running");
    s.paused = false;
    ++s.wakes;
    return 0;
}

// Test controls (fake_box_napi.cpp).
void FakeBoxConfigureProbe(bool gate)
{
    std::lock_guard<std::mutex> lock(State().mutex);
    State().probeGate = gate;
    if (!gate) State().gateOpened.notify_all();
}
void FakeBoxConfigure(int startMode, int closeMode, int dialsDuringStart, int dialFd, bool gate)
{
    std::lock_guard<std::mutex> lock(State().mutex);
    State().startMode = startMode;
    State().closeMode = closeMode;
    State().dialsDuringStart = dialsDuringStart;
    State().dialFd = dialFd;
    State().gate = gate;
}
void FakeBoxOpenGate()
{
    std::lock_guard<std::mutex> lock(State().mutex);
    State().gate = false;
    State().gateOpened.notify_all();
}
uint32_t FakeBoxDial(int32_t fd)
{
    uint32_t id;
    {
        std::lock_guard<std::mutex> lock(State().mutex);
        id = ++State().nextDial;
        State().dials[id] = INT32_MIN;
    }
    std::thread([id, fd] {
        const int32_t result = CallProtect(fd);
        std::lock_guard<std::mutex> lock(State().mutex);
        State().dials[id] = result;
        State().dialSettled.notify_all();
    }).detach();
    return id;
}
// False while the dial still waits for protection.
bool FakeBoxDialResult(uint32_t id, int32_t *result)
{
    std::lock_guard<std::mutex> lock(State().mutex);
    auto it = State().dials.find(id);
    if (it == State().dials.end() || it->second == INT32_MIN) return false;
    *result = it->second;
    return true;
}
void FakeBoxState(char *buffer, int32_t length)
{
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    const std::string text = std::string("{\"starts\":") + std::to_string(s.starts) + ",\"closes\":" +
        std::to_string(s.closes) + ",\"setCallbacks\":" + std::to_string(s.setCallbacks) + ",\"running\":" +
        (s.running ? "true" : "false") + ",\"uncertain\":" + (s.uncertain ? "true" : "false") +
        ",\"lastTunFd\":" + std::to_string(s.lastTunFd) + ",\"networkResets\":" + std::to_string(s.networkResets) +
        ",\"pauses\":" + std::to_string(s.pauses) + ",\"wakes\":" + std::to_string(s.wakes) +
        ",\"paused\":" + (s.paused ? "true" : "false") +
        ",\"lastConfigBytes\":" + std::to_string(s.lastConfig.size()) + ",\"lastWorkDirBytes\":" +
        std::to_string(s.lastWorkDir.size()) + ",\"startDials\":[" + s.startDialResults + "]}";
    std::strncpy(buffer, text.c_str(), static_cast<size_t>(length) - 1);
    buffer[length - 1] = 0;
}
}
