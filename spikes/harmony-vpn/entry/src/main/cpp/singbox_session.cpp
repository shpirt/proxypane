#include "singbox_session.h"

#if PP_SINGBOX_ENABLED
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <fcntl.h>
#include <map>
#include <memory>
#include <mutex>
#include <new>
#include <string>
#include <unistd.h>
#include "hilog/log.h"
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function"
#pragma clang diagnostic ignored "-Wunused-variable"
#include "libppsingbox.h"
#pragma clang diagnostic pop

namespace {
// Protect results: 0 means the platform protect call resolved for this fd.
constexpr int32_t kPending = INT32_MIN;
constexpr int32_t kNoBridge = -2, kQueueFailed = -3, kTimedOut = -4, kEnvGone = -5, kClosing = -6, kDupFailed = -7;
constexpr auto kProtectTimeout = std::chrono::seconds(5);

// One protect request. The platform call never sees the dialer's own fd: it
// gets `dup`, a duplicate owned by this bridge, so a late or slow protect can
// only ever reach the original socket, never a reused descriptor number. The
// ArkTS side closes `dup` once the platform call has settled or can no longer
// start; Go never touches it. The entry is erased when both sides are done.
struct Request {
    int32_t result = kPending; // What the waiting Go thread returns.
    int dup = -1;
    bool called = false;       // Handed to ArkTS, which calls connection.protect(dup).
    bool dupClosed = false;
    bool goDone = false;       // The Go thread stopped waiting (settled, timed out or released).
};

// Process-wide: the Go runtime and its callbacks are process-wide as well.
struct Bridge {
    std::mutex mutex;
    std::condition_variable settled;
    napi_threadsafe_function tsfn = nullptr;
    std::map<uint32_t, Request> pending;
    uint32_t nextRequest = 0;
    bool running = false, busy = false, closing = false, cleanupNeeded = false;
    uint64_t requests = 0, resolved = 0, rejected = 0, timeouts = 0, queueFailures = 0, late = 0, expired = 0,
             dupFailures = 0;
    // Protect round trip (queued on the Go thread until settled), for requests settled before the bound.
    uint64_t latencyCount = 0, latencySumUs = 0, latencyMaxUs = 0;
    uint64_t latencyBuckets[8] = {0}; // <=1, 2, 5, 10, 20, 50, 100 ms, >100 ms.
    std::string lastError;
};
Bridge &State()
{
    static Bridge *bridge = new Bridge; // Never destroyed: Go threads may still call in.
    return *bridge;
}
struct ProtectRequest {
    uint32_t id;
    int32_t fd; // The bridge-owned duplicate.
};

// Caller holds the bridge mutex.
void CloseDup(Request &request)
{
    if (!request.dupClosed) {
        close(request.dup);
        request.dupClosed = true;
    }
}
void EraseIfDone(Bridge &s, std::map<uint32_t, Request>::iterator it)
{
    if (it->second.goDone && it->second.dupClosed) s.pending.erase(it);
}
struct Work {
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    bool stop = false;
    int32_t fd = -1;
    std::string config, directory, result;
};

napi_value Fail(napi_env env, const char *message)
{
    napi_throw_error(env, "SINGBOX", message);
    return nullptr;
}
std::string Escape(const std::string &text)
{
    std::string out;
    for (char c : text.substr(0, 300)) {
        if (c == '"' || c == '\\') { out += '\\'; out += c; }
        else if (static_cast<unsigned char>(c) < 0x20) out += ' ';
        else out += c;
    }
    return out;
}
bool ReadString(napi_env env, napi_value value, std::string &out, size_t maximum)
{
    size_t size = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || size == 0 || size > maximum) return false;
    out.resize(size + 1);
    if (napi_get_value_string_utf8(env, value, out.data(), out.size(), &size) != napi_ok) return false;
    out.resize(size);
    return true;
}
bool ReadInteger(napi_env env, napi_value value, double minimum, double maximum, double &out)
{
    return napi_get_value_double(env, value, &out) == napi_ok && std::isfinite(out) && std::trunc(out) == out &&
           out >= minimum && out <= maximum;
}

void LogFromGo(int32_t level, const char *message)
{
    // sing-box levels: panic 0, fatal 1, error 2, warn 3, info 4, debug 5, trace 6.
    const LogLevel mapped = level <= 2 ? LOG_ERROR : level == 3 ? LOG_WARN : LOG_INFO;
    OH_LOG_Print(LOG_APP, mapped, 0x0D00, "SingBox", "%{public}s", message ? message : "");
}

// ArkTS thread (or env == nullptr while the queue is drained after release).
// A request whose dial already gave up is not handed to the platform at all.
void CallProtect(napi_env env, napi_value callback, void *, void *data)
{
    std::unique_ptr<ProtectRequest> request(static_cast<ProtectRequest *>(data));
    auto &s = State();
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        auto found = s.pending.find(request->id);
        if (found == s.pending.end()) return;
        if (env == nullptr || callback == nullptr || found->second.goDone) {
            if (found->second.goDone) ++s.expired;
            CloseDup(found->second);
            if (found->second.result == kPending) found->second.result = kEnvGone;
            s.settled.notify_all();
            EraseIfDone(s, found);
            return;
        }
        found->second.called = true;
    }
    napi_value args[2] = {nullptr, nullptr};
    if (napi_create_uint32(env, request->id, &args[0]) != napi_ok ||
        napi_create_int32(env, request->fd, &args[1]) != napi_ok ||
        napi_call_function(env, nullptr, callback, 2, args, nullptr) != napi_ok) {
        std::lock_guard<std::mutex> lock(s.mutex);
        auto found = s.pending.find(request->id);
        if (found == s.pending.end()) return;
        CloseDup(found->second);
        if (found->second.result == kPending) found->second.result = kEnvGone;
        s.settled.notify_all();
        EraseIfDone(s, found);
    }
}

// Called on a Go thread from the dialer's Control hook, before connect.
int32_t ProtectFromGo(int32_t fd)
{
    auto &s = State();
    std::unique_lock<std::mutex> lock(s.mutex);
    ++s.requests;
    if (!s.tsfn || s.closing) return kNoBridge;
    const int dup = fcntl(fd, F_DUPFD_CLOEXEC, 0);
    if (dup < 0) {
        ++s.dupFailures;
        return kDupFailed;
    }
    const uint32_t id = ++s.nextRequest;
    s.pending[id].dup = dup;
    const auto queuedAt = std::chrono::steady_clock::now();
    auto *request = new (std::nothrow) ProtectRequest{id, dup};
    const napi_threadsafe_function tsfn = s.tsfn;
    lock.unlock();
    if (!request || napi_call_threadsafe_function(tsfn, request, napi_tsfn_nonblocking) != napi_ok) {
        delete request;
        lock.lock();
        auto found = s.pending.find(id);
        close(found->second.dup); // Never queued: no platform call can refer to it.
        s.pending.erase(found);
        ++s.queueFailures;
        return kQueueFailed;
    }
    lock.lock();
    const bool done = s.settled.wait_for(lock, kProtectTimeout, [&] { return s.pending.at(id).result != kPending; });
    auto found = s.pending.find(id);
    const int32_t result = done ? found->second.result : kTimedOut;
    found->second.goDone = true; // A later settlement is counted as late; the ArkTS side closes the duplicate.
    EraseIfDone(s, found);
    if (done) {
        const uint64_t us = static_cast<uint64_t>(std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now() - queuedAt).count());
        static const uint64_t kLimitsUs[7] = {1000, 2000, 5000, 10000, 20000, 50000, 100000};
        size_t bucket = 7;
        for (size_t i = 0; i < 7; ++i) {
            if (us <= kLimitsUs[i]) {
                bucket = i;
                break;
            }
        }
        ++s.latencyBuckets[bucket];
        ++s.latencyCount;
        s.latencySumUs += us;
        if (us > s.latencyMaxUs) s.latencyMaxUs = us;
    }
    if (result == 0) ++s.resolved;
    else if (result == kTimedOut) ++s.timeouts;
    else ++s.rejected;
    return result;
}

std::string LatencyJson(const Bridge &s)
{
    std::string buckets;
    for (size_t i = 0; i < 8; ++i) buckets += (i ? "," : "") + std::to_string(s.latencyBuckets[i]);
    return ",\"latency\":{\"count\":" + std::to_string(s.latencyCount) + ",\"avgUs\":" +
        std::to_string(s.latencyCount ? s.latencySumUs / s.latencyCount : 0) + ",\"maxUs\":" +
        std::to_string(s.latencyMaxUs) + ",\"buckets\":[" + buckets + "]}";
}

size_t DupsOpen(const Bridge &s)
{
    size_t open = 0;
    for (const auto &entry : s.pending) open += !entry.second.dupClosed;
    return open;
}

std::string Snapshot()
{
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    const char *state = s.busy ? "busy" : (s.closing && s.cleanupNeeded) ? "failed" :
        s.running ? "running" : s.cleanupNeeded ? "failed" : "stopped";
    return std::string("{\"version\":1,\"state\":\"") + state +
        "\",\"protectCalls\":" + std::to_string(PpBoxMetric(0)) +
        ",\"protectFailures\":" + std::to_string(PpBoxMetric(1)) +
        ",\"tunOpened\":" + std::to_string(PpBoxMetric(2)) +
        ",\"tunNameQueried\":" + std::to_string(PpBoxMetric(3)) +
        ",\"tunNameMatched\":" + std::to_string(PpBoxMetric(4)) +
        ",\"requests\":" + std::to_string(s.requests) + ",\"resolved\":" + std::to_string(s.resolved) +
        ",\"rejected\":" + std::to_string(s.rejected) + ",\"timeouts\":" + std::to_string(s.timeouts) +
        ",\"queueFailures\":" + std::to_string(s.queueFailures) + ",\"late\":" + std::to_string(s.late) +
        ",\"expired\":" + std::to_string(s.expired) + ",\"dupFailures\":" + std::to_string(s.dupFailures) +
        ",\"dupsOpen\":" + std::to_string(DupsOpen(s)) + LatencyJson(s) +
        ",\"error\":\"" + Escape(s.lastError) + "\"}";
}

void ReleaseBridge(napi_env)
{
    auto &s = State();
    napi_threadsafe_function tsfn = nullptr;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        tsfn = s.tsfn;
        s.tsfn = nullptr;
        for (auto &entry : s.pending) if (entry.second.result == kPending) entry.second.result = kClosing;
        s.settled.notify_all();
    }
    // Queued requests are drained through CallProtect with env == nullptr and
    // close their duplicates; a duplicate whose platform call is in flight stays
    // open until that call settles (reported as dupsOpen).
    if (tsfn) napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
}

void Execute(napi_env, void *data)
{
    auto *work = static_cast<Work *>(data);
    char error[512] = {0};
    if (work->stop) {
        const int32_t code = PpBoxClose(error, sizeof(error));
        work->result = std::string("{\"version\":1,\"closed\":") + (code == 0 ? "true" : "false") +
            ",\"error\":\"" + Escape(error) + "\"}";
        std::lock_guard<std::mutex> lock(State().mutex);
        if (code == 0) {
            State().running = false;
            State().cleanupNeeded = false;
        }
        if (code != 0) State().lastError = error;
    } else {
        std::string request = R"({"policy":{"mode":"rule"},"options":)" + work->config + "}";
        const int32_t code = PpBoxStart(work->fd, request.data(), work->directory.data(), error, sizeof(error));
        work->result = std::string("{\"version\":1,\"started\":") + (code == 0 ? "true" : "false") +
            ",\"error\":\"" + Escape(error) + "\"}";
        std::lock_guard<std::mutex> lock(State().mutex);
        State().running = code == 0;
        State().cleanupNeeded = true; // Even failed acquisition must be explicitly released.
        if (code != 0) State().lastError = error;
    }
}
void Complete(napi_env env, napi_status status, void *data)
{
    std::unique_ptr<Work> work(static_cast<Work *>(data));
    auto &s = State();
    bool running;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        s.busy = false;
        running = s.running;
    }
    if (!running) ReleaseBridge(env); // Stopped or failed start: no further protect calls are served.
    if (!env) return;
    napi_delete_async_work(env, work->work);
    napi_value value = nullptr;
    if (status != napi_ok || napi_create_string_utf8(env, work->result.c_str(), work->result.size(), &value) != napi_ok) {
        napi_get_undefined(env, &value);
        napi_reject_deferred(env, work->deferred, value);
        return;
    }
    napi_resolve_deferred(env, work->deferred, value);
}
napi_value Queue(napi_env env, std::unique_ptr<Work> work)
{
    napi_value name = nullptr, promise = nullptr;
    if (napi_create_string_utf8(env, "SingBoxWork", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok)
        return Fail(env, "Cannot prepare sing-box work");
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
        napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Fail(env, "Cannot queue sing-box work");
    }
    work.release();
    return promise;
}

napi_value Start(napi_env env, napi_callback_info info)
{
    size_t argc = 5;
    napi_value args[5];
    double fd = 0;
    napi_valuetype type = napi_undefined;
    auto work = std::unique_ptr<Work>(new (std::nothrow) Work);
    if (!work || napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 4 ||
        !ReadInteger(env, args[0], 0, INT32_MAX, fd) || !ReadString(env, args[1], work->config, 16384) ||
        !ReadString(env, args[2], work->directory, 512) || napi_typeof(env, args[3], &type) != napi_ok ||
        type != napi_function)
        return Fail(env, "Expected borrowed TUN fd, config JSON, work directory and protect callback");
    auto &s = State();
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        if (s.busy || s.running || s.cleanupNeeded || s.tsfn) return Fail(env, "sing-box already running or settling");
    }
    napi_value name = nullptr;
    napi_threadsafe_function tsfn = nullptr;
    if (napi_create_string_utf8(env, "SingBoxProtect", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_threadsafe_function(env, args[3], nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                        CallProtect, &tsfn) != napi_ok)
        return Fail(env, "Cannot create protect bridge");
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        s.tsfn = tsfn;
        s.busy = true;
        s.closing = false;
        s.lastError.clear();
    }
    PpBoxSetCallbacks(ProtectFromGo, LogFromGo);
    work->fd = static_cast<int32_t>(fd);
    napi_value promise = Queue(env, std::move(work));
    if (!promise) {
        std::lock_guard<std::mutex> lock(s.mutex);
        s.busy = false;
    }
    if (!promise) ReleaseBridge(env);
    return promise;
}
napi_value Stop(napi_env env, napi_callback_info)
{
    auto work = std::unique_ptr<Work>(new (std::nothrow) Work);
    if (!work) return Fail(env, "Cannot allocate stop work");
    auto &s = State();
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        if (s.busy) return Fail(env, "sing-box still settling");
        s.busy = true;
        s.closing = true; // New protect requests fail; waiting dials are released below.
        for (auto &entry : s.pending) if (entry.second.result == kPending) entry.second.result = kClosing;
        s.settled.notify_all();
    }
    work->stop = true;
    napi_value promise = Queue(env, std::move(work));
    if (!promise) {
        std::lock_guard<std::mutex> lock(s.mutex);
        s.busy = false; // Preserve the owner and allow another queue attempt.
    }
    return promise;
}
napi_value Settled(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    double id = 0, code = 0;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        !ReadInteger(env, args[0], 1, UINT32_MAX, id) || !ReadInteger(env, args[1], INT32_MIN + 1, INT32_MAX, code))
        return Fail(env, "Expected protect request ID and result code");
    auto &s = State();
    bool consumed = false;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        auto found = s.pending.find(static_cast<uint32_t>(id));
        if (found != s.pending.end()) {
            // The platform call for this duplicate is over: it may be closed now.
            CloseDup(found->second);
            if (!found->second.goDone && found->second.result == kPending) {
                found->second.result = static_cast<int32_t>(code);
                consumed = true;
            }
            EraseIfDone(s, found);
        }
        if (!consumed) ++s.late;
        s.settled.notify_all();
    }
    napi_value result = nullptr;
    napi_get_boolean(env, consumed, &result);
    return result;
}
napi_value GetSnapshot(napi_env env, napi_callback_info)
{
    const std::string text = Snapshot();
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, text.c_str(), text.size(), &value) != napi_ok) return Fail(env, "Cannot create snapshot");
    return value;
}
} // namespace

bool RegisterSingBox(napi_env env, napi_value exports)
{
    napi_property_descriptor properties[] = {
        {"boxStart", nullptr, Start, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"boxStop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"boxProtectSettled", nullptr, Settled, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"boxSnapshot", nullptr, GetSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr}
    };
    return napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) == napi_ok;
}
std::string SingBoxSnapshot() { return Snapshot(); }
#else
bool RegisterSingBox(napi_env, napi_value) { return true; }
std::string SingBoxSnapshot() { return "{}"; }
#endif
