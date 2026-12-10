// Node-API surface of the process's single core session (SessionOwner). Protection requests reach
// the ArkTS thread through one thread-safe function; start, stop and drain block on worker threads.
#include "session_napi.h"
#include "protection_queue.h"
#include "session_owner.h"
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <new>
#include <string>
#if defined(__OHOS__)
#include "hilog/log.h"
#endif

namespace {
using proxypane::SessionOwner;
constexpr auto kDrainBound = std::chrono::seconds(5);
constexpr size_t kMaxConfig = 1024 * 1024, kMaxWorkDir = 1024, kMaxNodeId = 256, kMaxProbeReq = 16384,
                 kMaxLocalDns = 2048;

void LogFromCore(int32_t level, const char *message)
{
    SessionOwner::Process().RecordLog(level, message);
#if defined(__OHOS__)
    const LogLevel mapped = level == kPpLogError ? LOG_ERROR : level == kPpLogWarn ? LOG_WARN : LOG_INFO;
    OH_LOG_Print(LOG_APP, mapped, 0x0D01, "ProxyPaneCore", "%{private}s", message);
#endif
}

class TsfnDispatcher final : public proxypane::Dispatcher {
public:
    void SetFunction(napi_threadsafe_function function) { function_ = function; }
    bool Dispatch(uint32_t id) override
    {
        // Held across the call: the finalizer takes this lock before the runtime frees the function.
        std::lock_guard<std::mutex> lock(mutex_);
        return Open() && napi_call_threadsafe_function(function_, reinterpret_cast<void *>(static_cast<uintptr_t>(id)),
                                                       napi_tsfn_nonblocking) == napi_ok;
    }
    void Close() override
    {
        std::lock_guard<std::mutex> lock(mutex_);
        orphaned_ = true;
    }
    void Release() override
    {
        napi_threadsafe_function function = nullptr;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (Open()) function = function_;
            released_ = true;
        }
        // A finalized or orphaned function belongs to the runtime; touching it could be a use after free.
        if (function) napi_release_threadsafe_function(function, napi_tsfn_release);
    }
    void Finalized()
    {
        std::lock_guard<std::mutex> lock(mutex_);
        finalized_ = true;
    }
private:
    bool Open() const { return function_ && !released_ && !finalized_ && !orphaned_; }
    std::mutex mutex_;
    napi_threadsafe_function function_ = nullptr;
    bool released_ = false, finalized_ = false, orphaned_ = false;
};

void FinalizeDispatcher(napi_env, void *data, void *)
{
    static_cast<TsfnDispatcher *>(data)->Finalized();
    SessionOwner::Process().DispatcherFinalized();
}

// ArkTS thread: onProtect(id, duplicate). env is null while the runtime discards queued items; the
// request then ends at its worker deadline or on Cancel/Stop without a platform call.
void CallProtect(napi_env env, napi_value callback, void *, void *data)
{
    const uint32_t id = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(data));
    if (env == nullptr || callback == nullptr) return;
    auto &owner = SessionOwner::Process();
    const int duplicate = owner.Deliver(id);
    if (duplicate < 0) return; // Expired, cancelled or already delivered: no platform call.
    napi_value args[2] = {nullptr, nullptr}, undefined = nullptr;
    if (napi_get_undefined(env, &undefined) != napi_ok || napi_create_uint32(env, id, &args[0]) != napi_ok ||
        napi_create_int32(env, duplicate, &args[1]) != napi_ok) {
        owner.Settle(id, false); // JS never saw the duplicate, so no platform call can use it.
        return;
    }
    if (napi_call_function(env, undefined, callback, 2, args, nullptr) != napi_ok) {
        // JS may have started the platform call before failing: the duplicate stays owned (until
        // process exit at worst) rather than risk closing a descriptor the platform still uses.
        owner.RecordCallFailure();
    }
}

napi_value Throw(napi_env env, const char *code, const std::string &message)
{
    napi_throw_error(env, code, message.c_str());
    return nullptr;
}
napi_value Undefined(napi_env env)
{
    napi_value value = nullptr;
    napi_get_undefined(env, &value);
    return value;
}
bool ReadString(napi_env env, napi_value value, std::string &out, size_t maximum)
{
    size_t size = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || size == 0 || size > maximum) return false;
    out.resize(size + 1);
    if (napi_get_value_string_utf8(env, value, &out[0], out.size(), &size) != napi_ok) return false;
    out.resize(size);
    return std::memchr(out.data(), 0, out.size()) == nullptr;
}
bool ReadInteger(napi_env env, napi_value value, double minimum, double maximum, double &out)
{
    return napi_get_value_double(env, value, &out) == napi_ok && std::isfinite(out) && std::trunc(out) == out &&
           out >= minimum && out <= maximum;
}
bool HasControlChars(const std::string &text)
{
    for (unsigned char c : text) {
        if (c < 0x20 || c == 0x7f) return true;
    }
    return false;
}

// One blocking owner call on a worker thread, settled as a promise on the ArkTS thread.
struct Work {
    enum class Kind { Start, Reload, Stop, Drain, Groups, SelectNode, Probe, Connections, CheckConfig, GetMode, SetMode,
                      ResetNetwork, SetLocalDns, Pause, Wake };
    explicit Work(Kind value) : kind(value) {}
    const Kind kind;
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    int32_t tunFd = -1, offset = 0, limit = 0;
    std::string config, workDir, groupId, nodeId, requestJson, mode, payload;
    bool executed = false, returnsPayload = false;
    SessionOwner::Result result{false, "not_run", ""};
};

void Execute(napi_env, void *data)
{
    auto *work = static_cast<Work *>(data);
    auto &owner = SessionOwner::Process();
    work->executed = true;
    switch (work->kind) {
        case Work::Kind::Start:
            work->result = owner.RunStart(work->tunFd, std::move(work->config), std::move(work->workDir), LogFromCore);
            break;
        case Work::Kind::Reload:
            work->result = owner.Reload(work->tunFd, std::move(work->config), std::move(work->workDir), LogFromCore);
            break;
        case Work::Kind::Stop: work->result = owner.Stop(); break;
        case Work::Kind::Groups: {
            work->returnsPayload = true;
            auto res = owner.ListGroups(work->offset, work->limit);
            work->result = {res.ok, res.code, res.code};
            work->payload = std::move(res.payload);
            break;
        }
        case Work::Kind::SelectNode:
            work->result = owner.SelectNode(work->groupId, work->nodeId);
            break;
        case Work::Kind::Probe: {
            work->returnsPayload = true;
            auto res = owner.Probe(work->requestJson);
            work->result = {res.ok, res.code, res.code};
            work->payload = std::move(res.payload);
            break;
        }
        case Work::Kind::Connections: {
            work->returnsPayload = true;
            auto res = owner.Connections(work->requestJson);
            work->result = {res.ok, res.code, res.code};
            work->payload = std::move(res.payload);
            break;
        }
        case Work::Kind::CheckConfig:
            work->result = owner.CheckConfig(work->config, work->workDir);
            break;
        case Work::Kind::GetMode: {
            work->returnsPayload = true;
            auto res = owner.GetMode();
            work->result = {res.ok, res.code, res.code};
            work->payload = std::move(res.payload);
            break;
        }
        case Work::Kind::SetMode:
            work->result = owner.SetMode(work->mode);
            break;
        case Work::Kind::ResetNetwork:
            work->result = owner.ResetNetwork();
            break;
        case Work::Kind::SetLocalDns:
            work->result = owner.SetLocalDns(work->requestJson);
            break;
        case Work::Kind::Pause:
            work->result = owner.Pause();
            break;
        case Work::Kind::Wake:
            work->result = owner.Wake();
            break;
        default: work->result = owner.Drain(kDrainBound); break;
    }
}
void Complete(napi_env env, napi_status, void *data)
{
    std::unique_ptr<Work> work(static_cast<Work *>(data));
    // A start that never ran still needs to release its protection dispatcher.
    if (!work->executed && work->kind == Work::Kind::Start) SessionOwner::Process().AbortStart("start_not_run");
    if (env == nullptr) return;
    napi_delete_async_work(env, work->work);
    if (work->executed && work->result.ok) {
        if (work->returnsPayload) {
            napi_value value = nullptr;
            if (napi_create_string_utf8(env, work->payload.c_str(), work->payload.size(), &value) == napi_ok) {
                napi_resolve_deferred(env, work->deferred, value);
                return;
            }
            work->result = {false, "result_unavailable", "Cannot create result string"};
        } else {
            napi_resolve_deferred(env, work->deferred, Undefined(env));
            return;
        }
    }
    napi_value code = nullptr, message = nullptr, error = nullptr;
    const std::string text = work->result.detail.empty() ? work->result.code : work->result.detail;
    if (napi_create_string_utf8(env, work->result.code, NAPI_AUTO_LENGTH, &code) != napi_ok ||
        napi_create_string_utf8(env, text.c_str(), text.size(), &message) != napi_ok ||
        napi_create_error(env, code, message, &error) != napi_ok) {
        error = Undefined(env);
    }
    napi_reject_deferred(env, work->deferred, error);
}
// Queues the work or returns nullptr with an exception pending; the caller keeps ownership on failure.
napi_value Queue(napi_env env, Work *work, const char *name)
{
    napi_value resource = nullptr, promise = nullptr;
    if (napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &resource) != napi_ok ||
        napi_create_async_work(env, nullptr, resource, Execute, Complete, work, &work->work) != napi_ok)
        return Throw(env, "work_unavailable", "Cannot create session work");
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Throw(env, "work_unavailable", "Cannot create session promise");
    }
    if (napi_queue_async_work(env, work->work) != napi_ok) {
        // This Promise will never escape the bridge. Settle it to release the deferred handle.
        napi_resolve_deferred(env, work->deferred, Undefined(env));
        napi_delete_async_work(env, work->work);
        return Throw(env, "work_unavailable", "Cannot queue session work");
    }
    return promise;
}

// sessionStart(tunFd, config, workDir, onProtect): Promise<void>. Validation precedes the claim, so
// invalid input never consumes the process; every later failure leaves the claim latched.
napi_value Start(napi_env env, napi_callback_info info)
{
    size_t argc = 5;
    napi_value args[5];
    double fd = 0;
    napi_valuetype type = napi_undefined;
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::Start));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 4 ||
        !ReadInteger(env, args[0], 0, INT32_MAX, fd) || !ReadString(env, args[1], work->config, kMaxConfig) ||
        !ReadString(env, args[2], work->workDir, kMaxWorkDir) || napi_typeof(env, args[3], &type) != napi_ok ||
        type != napi_function)
        return Throw(env, "invalid_argument", "Expected a borrowed TUN fd, config JSON, work directory and protect callback");
    work->tunFd = static_cast<int32_t>(fd);
    auto &owner = SessionOwner::Process();
    const SessionOwner::Result claim = owner.Claim();
    if (!claim.ok) return Throw(env, claim.code, claim.detail);
    std::shared_ptr<TsfnDispatcher> dispatcher(new (std::nothrow) TsfnDispatcher);
    napi_value name = nullptr;
    napi_threadsafe_function function = nullptr;
    if (!dispatcher || napi_create_string_utf8(env, "ProxyPaneProtect", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_threadsafe_function(env, args[3], nullptr, name, proxypane::ProtectionQueue::kDefaultCapacity, 1,
                                        dispatcher.get(), FinalizeDispatcher, nullptr, CallProtect, &function) != napi_ok) {
        owner.AbortStart("dispatcher_unavailable");
        return Throw(env, "dispatcher_unavailable", "Cannot create the protection dispatcher");
    }
    dispatcher->SetFunction(function);
    owner.Attach(dispatcher, env);
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionStart");
    if (!promise) {
        owner.AbortStart("work_unavailable");
        return nullptr;
    }
    work.release();
    return promise;
}
napi_value QueueOwnerCall(napi_env env, Work::Kind kind, const char *name)
{
    std::unique_ptr<Work> work(new (std::nothrow) Work(kind));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    napi_value promise = Queue(env, work.get(), name);
    if (promise) work.release();
    return promise;
}
// sessionStop(): Promise<void>. Closes protection, then the core.
napi_value Stop(napi_env env, napi_callback_info)
{
    return QueueOwnerCall(env, Work::Kind::Stop, "ProxyPaneSessionStop");
}
// sessionDrain(): Promise<void>. Resolves only after every protection request ended, every
// delivered duplicate settled and the dispatcher finalized.
napi_value Drain(napi_env env, napi_callback_info)
{
    return QueueOwnerCall(env, Work::Kind::Drain, "ProxyPaneSessionDrain");
}
// sessionCancel(): void. Wakes core threads waiting for protection; idempotent.
napi_value Cancel(napi_env env, napi_callback_info)
{
    SessionOwner::Process().Cancel();
    return Undefined(env);
}
// sessionSettle(id, protectedOk): boolean. The platform call for this duplicate has settled; false if
// the waiting dial had already ended (the duplicate is still released).
napi_value Settle(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    double id = 0;
    bool protectedOk = false;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        !ReadInteger(env, args[0], 1, UINT32_MAX, id) || napi_get_value_bool(env, args[1], &protectedOk) != napi_ok)
        return Throw(env, "invalid_argument", "Expected a protection request id and a boolean result");
    napi_value result = nullptr;
    napi_get_boolean(env, SessionOwner::Process().Settle(static_cast<uint32_t>(id), protectedOk), &result);
    return result;
}
napi_value GetSnapshot(napi_env env, napi_callback_info)
{
    const std::string text = SessionOwner::Process().Snapshot();
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, text.c_str(), text.size(), &value) != napi_ok)
        return Throw(env, "snapshot_unavailable", "Cannot create the session snapshot");
    return value;
}
napi_value PullLogs(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    double afterSeq = 0;
    double limit = 0;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        !ReadInteger(env, args[0], 0, 9007199254740991.0, afterSeq) || !ReadInteger(env, args[1], 1, 64, limit))
        return Throw(env, "invalid_argument", "Expected an afterSeq cursor and a limit (1..64)");
    const std::string text =
        SessionOwner::Process().PullLogs(static_cast<uint64_t>(afterSeq), static_cast<size_t>(limit));
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, text.c_str(), text.size(), &value) != napi_ok)
        return Throw(env, "logs_unavailable", "Cannot create the log page");
    return value;
}

napi_value Groups(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    double offset = 0, limit = 0;
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::Groups));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        !ReadInteger(env, args[0], 0, 100000, offset) || !ReadInteger(env, args[1], 1, 32, limit))
        return Throw(env, "invalid_argument", "Expected offset (0..100000) and limit (1..32)");
    work->offset = static_cast<int32_t>(offset);
    work->limit = static_cast<int32_t>(limit);
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionGroups");
    if (promise) work.release();
    return promise;
}

napi_value SelectNode(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::SelectNode));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        !ReadString(env, args[0], work->groupId, kMaxNodeId) ||
        !ReadString(env, args[1], work->nodeId, kMaxNodeId) ||
        HasControlChars(work->groupId) || HasControlChars(work->nodeId))
        return Throw(env, "invalid_argument", "Expected valid groupId and nodeId");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionSelectNode");
    if (promise) work.release();
    return promise;
}

napi_value Probe(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::Probe));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 1 ||
        !ReadString(env, args[0], work->requestJson, kMaxProbeReq) || work->requestJson.size() < 2)
        return Throw(env, "invalid_argument", "Expected probe request JSON");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionProbe");
    if (promise) work.release();
    return promise;
}
napi_value Connections(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::Connections));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 1 ||
        !ReadString(env, args[0], work->requestJson, 256) || work->requestJson.size() < 2)
        return Throw(env, "invalid_argument", "Expected connections request JSON");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionConnections");
    if (promise) work.release();
    return promise;
}

napi_value CheckConfig(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::CheckConfig));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        !ReadString(env, args[0], work->config, kMaxConfig) ||
        !ReadString(env, args[1], work->workDir, kMaxWorkDir) || HasControlChars(work->workDir))
        return Throw(env, "invalid_argument", "Expected config JSON and work directory");
    napi_value promise = Queue(env, work.get(), "ProxyPaneCheckConfig");
    if (promise) work.release();
    return promise;
}

napi_value GetMode(napi_env env, napi_callback_info info)
{
    size_t argc = 1;
    napi_value args[1];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::GetMode));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 0)
        return Throw(env, "invalid_argument", "sessionGetMode takes no arguments");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionGetMode");
    if (promise) work.release();
    return promise;
}

napi_value SetMode(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::SetMode));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 1 ||
        !ReadString(env, args[0], work->mode, kMaxNodeId) || HasControlChars(work->mode))
        return Throw(env, "invalid_argument", "Expected a valid mode name");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionSetMode");
    if (promise) work.release();
    return promise;
}

napi_value ResetNetwork(napi_env env, napi_callback_info info)
{
    size_t argc = 1;
    napi_value args[1];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::ResetNetwork));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 0)
        return Throw(env, "invalid_argument", "sessionResetNetwork takes no arguments");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionResetNetwork");
    if (promise) work.release();
    return promise;
}

napi_value SetLocalDns(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::SetLocalDns));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 1 ||
        !ReadString(env, args[0], work->requestJson, kMaxLocalDns) || HasControlChars(work->requestJson))
        return Throw(env, "invalid_argument", "Expected local DNS server list JSON");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionSetLocalDns");
    if (promise) work.release();
    return promise;
}

napi_value Reload(napi_env env, napi_callback_info info)
{
    size_t argc = 4;
    napi_value args[4];
    double fd = 0;
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::Reload));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 3 ||
        !ReadInteger(env, args[0], 0, INT32_MAX, fd) || !ReadString(env, args[1], work->config, kMaxConfig) ||
        !ReadString(env, args[2], work->workDir, kMaxWorkDir) || HasControlChars(work->workDir))
        return Throw(env, "invalid_argument", "Expected a borrowed TUN fd, config JSON and work directory");
    work->tunFd = static_cast<int32_t>(fd);
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionReload");
    if (promise) work.release();
    return promise;
}

napi_value Pause(napi_env env, napi_callback_info info)
{
    size_t argc = 1;
    napi_value args[1];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::Pause));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 0)
        return Throw(env, "invalid_argument", "sessionPause takes no arguments");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionPause");
    if (promise) work.release();
    return promise;
}

napi_value Wake(napi_env env, napi_callback_info info)
{
    size_t argc = 1;
    napi_value args[1];
    std::unique_ptr<Work> work(new (std::nothrow) Work(Work::Kind::Wake));
    if (!work) return Throw(env, "allocation_failed", "Cannot allocate session work");
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 0)
        return Throw(env, "invalid_argument", "sessionWake takes no arguments");
    napi_value promise = Queue(env, work.get(), "ProxyPaneSessionWake");
    if (promise) work.release();
    return promise;
}

// Diagnostics only. It may never run (it did not on UI-initiated stop), and platform protect calls
// may still be in flight, so it closes nothing that the platform could still use.
void EnvironmentCleanup(void *environment)
{
    auto &owner = SessionOwner::Process();
    owner.EnvironmentExited(environment);
#if defined(__OHOS__)
    const std::string snapshot = owner.Snapshot();
    OH_LOG_Print(LOG_APP, LOG_WARN, 0x0D01, "ProxyPaneSession", "environment exited; process latched %{public}s",
                 snapshot.c_str());
#endif
}
} // namespace

bool RegisterSession(napi_env env, napi_value exports)
{
    napi_property_descriptor properties[] = {
        {"sessionStart", nullptr, Start, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionCancel", nullptr, Cancel, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionStop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionDrain", nullptr, Drain, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionSettle", nullptr, Settle, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionSnapshot", nullptr, GetSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionLogs", nullptr, PullLogs, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionGroups", nullptr, Groups, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionSelectNode", nullptr, SelectNode, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionProbe", nullptr, Probe, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionConnections", nullptr, Connections, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"checkConfig", nullptr, CheckConfig, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionGetMode", nullptr, GetMode, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionSetMode", nullptr, SetMode, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionResetNetwork", nullptr, ResetNetwork, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionSetLocalDns", nullptr, SetLocalDns, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionReload", nullptr, Reload, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionPause", nullptr, Pause, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"sessionWake", nullptr, Wake, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    return napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) == napi_ok &&
           napi_add_env_cleanup_hook(env, EnvironmentCleanup, env) == napi_ok;
}
