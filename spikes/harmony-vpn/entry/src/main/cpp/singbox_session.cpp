#include "singbox_session.h"

#if PP_SINGBOX_ENABLED
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <new>
#include <string>
#include "hilog/log.h"
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function"
#pragma clang diagnostic ignored "-Wunused-variable"
#include "libppsingbox.h"
#pragma clang diagnostic pop

namespace {
// Protect results: 0 means the platform protect call resolved for this fd.
constexpr int32_t kPending = INT32_MIN;
constexpr int32_t kNoBridge = -2, kQueueFailed = -3, kTimedOut = -4, kEnvGone = -5, kClosing = -6;
constexpr auto kProtectTimeout = std::chrono::seconds(5);

// Process-wide: the Go runtime and its callbacks are process-wide as well.
struct Bridge {
    std::mutex mutex;
    std::condition_variable settled;
    napi_threadsafe_function tsfn = nullptr;
    std::map<uint32_t, int32_t> pending;
    uint32_t nextRequest = 0;
    bool running = false, busy = false, closing = false;
    uint64_t requests = 0, resolved = 0, rejected = 0, timeouts = 0, queueFailures = 0, late = 0;
    std::string lastError;
};
Bridge &State()
{
    static Bridge *bridge = new Bridge; // Never destroyed: Go threads may still call in.
    return *bridge;
}
struct ProtectRequest {
    uint32_t id;
    int32_t fd;
};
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

void CallProtect(napi_env env, napi_value callback, void *, void *data)
{
    std::unique_ptr<ProtectRequest> request(static_cast<ProtectRequest *>(data));
    auto &s = State();
    napi_value args[2] = {nullptr, nullptr};
    if (env == nullptr || callback == nullptr || napi_create_uint32(env, request->id, &args[0]) != napi_ok ||
        napi_create_int32(env, request->fd, &args[1]) != napi_ok ||
        napi_call_function(env, nullptr, callback, 2, args, nullptr) != napi_ok) {
        std::lock_guard<std::mutex> lock(s.mutex);
        auto found = s.pending.find(request->id);
        if (found != s.pending.end() && found->second == kPending) found->second = kEnvGone;
        s.settled.notify_all();
    }
}

// Called on a Go thread from the dialer's Control hook, before connect.
int32_t ProtectFromGo(int32_t fd)
{
    auto &s = State();
    std::unique_lock<std::mutex> lock(s.mutex);
    ++s.requests;
    if (!s.tsfn || s.closing) return kNoBridge;
    const uint32_t id = ++s.nextRequest;
    s.pending[id] = kPending;
    auto *request = new (std::nothrow) ProtectRequest{id, fd};
    const napi_threadsafe_function tsfn = s.tsfn;
    lock.unlock();
    if (!request || napi_call_threadsafe_function(tsfn, request, napi_tsfn_nonblocking) != napi_ok) {
        delete request;
        lock.lock();
        s.pending.erase(id);
        ++s.queueFailures;
        return kQueueFailed;
    }
    lock.lock();
    const bool done = s.settled.wait_for(lock, kProtectTimeout, [&] { return s.pending[id] != kPending; });
    int32_t result = done ? s.pending[id] : kTimedOut;
    s.pending.erase(id); // A late settlement for this id is counted and ignored.
    if (result == 0) ++s.resolved;
    else if (result == kTimedOut) ++s.timeouts;
    else ++s.rejected;
    return result;
}

std::string Snapshot()
{
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    const char *state = s.busy ? "busy" : s.running ? "running" : "stopped";
    return std::string("{\"version\":1,\"state\":\"") + state +
        "\",\"protectCalls\":" + std::to_string(PpBoxMetric(0)) +
        ",\"protectFailures\":" + std::to_string(PpBoxMetric(1)) +
        ",\"tunOpened\":" + std::to_string(PpBoxMetric(2)) +
        ",\"tunNameQueried\":" + std::to_string(PpBoxMetric(3)) +
        ",\"tunNameMatched\":" + std::to_string(PpBoxMetric(4)) +
        ",\"requests\":" + std::to_string(s.requests) + ",\"resolved\":" + std::to_string(s.resolved) +
        ",\"rejected\":" + std::to_string(s.rejected) + ",\"timeouts\":" + std::to_string(s.timeouts) +
        ",\"queueFailures\":" + std::to_string(s.queueFailures) + ",\"late\":" + std::to_string(s.late) +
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
        for (auto &entry : s.pending) if (entry.second == kPending) entry.second = kClosing;
        s.settled.notify_all();
    }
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
        State().running = false;
        if (code != 0) State().lastError = error;
    } else {
        const int32_t code = PpBoxStart(work->fd, work->config.data(), work->directory.data(), error, sizeof(error));
        work->result = std::string("{\"version\":1,\"started\":") + (code == 0 ? "true" : "false") +
            ",\"error\":\"" + Escape(error) + "\"}";
        std::lock_guard<std::mutex> lock(State().mutex);
        State().running = code == 0;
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
        if (s.busy || s.running || s.tsfn) return Fail(env, "sing-box already running or settling");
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
    auto &s = State();
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        if (s.busy || !s.running) return Fail(env, "sing-box not running or settling");
        s.busy = true;
        s.closing = true; // New protect requests fail; waiting dials are released below.
        for (auto &entry : s.pending) if (entry.second == kPending) entry.second = kClosing;
        s.settled.notify_all();
    }
    auto work = std::unique_ptr<Work>(new (std::nothrow) Work);
    if (!work) return Fail(env, "Cannot allocate stop work");
    work->stop = true;
    return Queue(env, std::move(work));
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
        if (found != s.pending.end() && found->second == kPending) {
            found->second = static_cast<int32_t>(code);
            consumed = true;
        } else {
            ++s.late;
        }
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
#else
bool RegisterSingBox(napi_env, napi_value) { return true; }
#endif
