#include "control_server.h"
#include "control_server_engine.h"
#include <cmath>
#include <memory>
#include <mutex>
#include <new>
#include <string>

namespace {
// One control server per process; the engine owns every descriptor.
struct Bridge {
    std::mutex mutex;
    std::shared_ptr<pp::control::Server> server;
    napi_threadsafe_function tsfn = nullptr;
    bool stopping = false;
};
Bridge &State()
{
    static Bridge *bridge = new Bridge; // Never destroyed: the worker may still deliver during teardown.
    return *bridge;
}
struct StopWork {
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    std::shared_ptr<pp::control::Server> server;
    std::string stats;
};

napi_value Fail(napi_env env, const char *message)
{
    napi_throw_error(env, "CONTROL_SERVER", message);
    return nullptr;
}
bool ReadString(napi_env env, napi_value value, std::string &out, size_t maximum)
{
    size_t size = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || size > maximum) return false;
    out.resize(size + 1);
    if (napi_get_value_string_utf8(env, value, out.data(), out.size(), &size) != napi_ok) return false;
    out.resize(size);
    return true;
}
bool ReadNumber(napi_env env, napi_value value, double minimum, double maximum, double &out)
{
    return napi_get_value_double(env, value, &out) == napi_ok && std::isfinite(out) && std::trunc(out) == out &&
           out >= minimum && out <= maximum;
}
const char *KindName(pp::control::Event::Kind kind)
{
    switch (kind) {
        case pp::control::Event::Kind::Accepted: return "accepted";
        case pp::control::Event::Kind::Frame: return "frame";
        case pp::control::Event::Kind::Closed: return "closed";
        default: return "rejected";
    }
}

void Delivered(uint32_t client)
{
    auto &s = State();
    std::shared_ptr<pp::control::Server> server;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        server = s.server;
    }
    if (server) server->Delivered(client);
}

// ArkTS thread: onEvent(kind, client, peerPid, peerUid, data). A frame counts
// as delivered once this call returns, whether or not the handler succeeded,
// so the engine's per-client queue cap can never wedge a connection.
void CallEvent(napi_env env, napi_value callback, void *, void *data)
{
    std::unique_ptr<pp::control::Event> event(static_cast<pp::control::Event *>(data));
    const bool frame = event->kind == pp::control::Event::Kind::Frame;
    napi_value args[5] = {nullptr, nullptr, nullptr, nullptr, nullptr};
    if (env != nullptr && callback != nullptr &&
        napi_create_string_utf8(env, KindName(event->kind), NAPI_AUTO_LENGTH, &args[0]) == napi_ok &&
        napi_create_uint32(env, event->client, &args[1]) == napi_ok &&
        napi_create_int64(env, event->peerPid, &args[2]) == napi_ok &&
        napi_create_int64(env, event->peerUid, &args[3]) == napi_ok &&
        napi_create_string_utf8(env, event->data.c_str(), event->data.size(), &args[4]) == napi_ok) {
        napi_call_function(env, nullptr, callback, 5, args, nullptr);
    }
    if (frame) Delivered(event->client);
}

napi_value Start(napi_env env, napi_callback_info info)
{
    size_t argc = 4;
    napi_value args[4];
    std::string path;
    double uid = 0;
    napi_valuetype type = napi_undefined;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 3 ||
        !ReadString(env, args[0], path, 100) || path.empty() || !ReadNumber(env, args[1], 0, 4294967295.0, uid) ||
        napi_typeof(env, args[2], &type) != napi_ok || type != napi_function)
        return Fail(env, "Expected endpoint path, own uid and event callback");
    auto &s = State();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (s.server || s.tsfn) return Fail(env, "Control server already running or stopping");
    napi_value name = nullptr;
    if (napi_create_string_utf8(env, "ControlServerEvents", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_threadsafe_function(env, args[2], nullptr, name, 256, 1, nullptr, nullptr, nullptr, CallEvent,
                                        &s.tsfn) != napi_ok)
        return Fail(env, "Cannot create control event bridge");
    const napi_threadsafe_function tsfn = s.tsfn;
    try {
        s.server = pp::control::Server::Start(path, static_cast<int64_t>(uid), [tsfn](pp::control::Event &&event) {
            auto *copy = new (std::nothrow) pp::control::Event(std::move(event));
            if (!copy) return false;
            // Nonblocking: a full queue drops and counts the event instead of stalling the worker.
            if (napi_call_threadsafe_function(tsfn, copy, napi_tsfn_nonblocking) != napi_ok) {
                delete copy;
                return false;
            }
            return true;
        });
    } catch (const std::exception &error) {
        napi_release_threadsafe_function(s.tsfn, napi_tsfn_abort);
        s.tsfn = nullptr;
        return Fail(env, error.what());
    }
    s.stopping = false;
    napi_value result = nullptr;
    napi_get_boolean(env, true, &result);
    return result;
}
napi_value Send(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    double client = 0;
    std::string text;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        !ReadNumber(env, args[0], 1, 4294967295.0, client) || !ReadString(env, args[1], text, pp::control::kMaxResponseFrame))
        return Fail(env, "Expected client id and one frame without newline");
    if (text.find('\n') != std::string::npos) return Fail(env, "Frame must not contain a newline");
    auto &s = State();
    std::shared_ptr<pp::control::Server> server;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        server = s.stopping ? nullptr : s.server;
    }
    napi_value result = nullptr;
    napi_get_boolean(env, server && server->Send(static_cast<uint32_t>(client), text), &result);
    return result;
}
napi_value Close(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    double client = 0;
    std::string reason;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
        !ReadNumber(env, args[0], 1, 4294967295.0, client) || !ReadString(env, args[1], reason, 80))
        return Fail(env, "Expected client id and close reason");
    auto &s = State();
    std::shared_ptr<pp::control::Server> server;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        server = s.stopping ? nullptr : s.server;
    }
    napi_value result = nullptr;
    napi_get_boolean(env, server && server->Close(static_cast<uint32_t>(client), reason), &result);
    return result;
}
napi_value Stats(napi_env env, napi_callback_info)
{
    auto &s = State();
    std::shared_ptr<pp::control::Server> server;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        server = s.server;
    }
    const std::string text = server ? server->Stats() : "{\"version\":1,\"running\":false}";
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, text.c_str(), text.size(), &value) != napi_ok) return Fail(env, "Cannot create stats");
    return value;
}
void StopExecute(napi_env, void *data)
{
    auto *work = static_cast<StopWork *>(data);
    work->server->Stop(); // Joins the worker; no further events are produced after this.
    work->stats = work->server->Stats();
}
void StopComplete(napi_env env, napi_status status, void *data)
{
    std::unique_ptr<StopWork> work(static_cast<StopWork *>(data));
    auto &s = State();
    napi_threadsafe_function tsfn = nullptr;
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        tsfn = s.tsfn;
        s.tsfn = nullptr;
        s.server.reset();
        s.stopping = false;
    }
    if (tsfn) napi_release_threadsafe_function(tsfn, napi_tsfn_release);
    if (!env) return;
    napi_delete_async_work(env, work->work);
    napi_value value = nullptr;
    if (status != napi_ok || napi_create_string_utf8(env, work->stats.c_str(), work->stats.size(), &value) != napi_ok) {
        napi_get_undefined(env, &value);
        napi_reject_deferred(env, work->deferred, value);
        return;
    }
    napi_resolve_deferred(env, work->deferred, value);
}
struct AsyncWorkGuard {
    napi_env env = nullptr;
    napi_async_work work = nullptr;
    ~AsyncWorkGuard()
    {
        if (work != nullptr) {
            napi_delete_async_work(env, work);
        }
    }
    void release() { work = nullptr; }
};

napi_value Stop(napi_env env, napi_callback_info)
{
    auto &s = State();
    std::unique_ptr<StopWork> work(new (std::nothrow) StopWork);
    if (!work) return Fail(env, "Cannot allocate stop work");
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        if (!s.server || s.stopping) return Fail(env, "Control server not running or already stopping");
        s.stopping = true;
        work->server = s.server;
    }
    napi_value name = nullptr, promise = nullptr;
    if (napi_create_string_utf8(env, "ControlServerStop", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
        napi_create_async_work(env, nullptr, name, StopExecute, StopComplete, work.get(), &work->work) != napi_ok) {
        std::lock_guard<std::mutex> lock(s.mutex);
        s.stopping = false;
        return Fail(env, "Cannot queue control server stop");
    }
    AsyncWorkGuard guard{env, work->work};
    if (napi_queue_async_work(env, work->work) != napi_ok) {
        std::lock_guard<std::mutex> lock(s.mutex);
        s.stopping = false;
        return Fail(env, "Cannot queue control server stop");
    }
    guard.release();
    work.release();
    return promise;
}
}

bool RegisterControlServer(napi_env env, napi_value exports)
{
    napi_property_descriptor properties[] = {
        {"controlServerStart", nullptr, Start, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"controlServerSend", nullptr, Send, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"controlServerClose", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"controlServerStop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"controlServerStats", nullptr, Stats, nullptr, nullptr, nullptr, napi_default, nullptr}
    };
    return napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) == napi_ok;
}
