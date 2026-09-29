#include "tun_echo.h"
#include "tun_echo_engine.h"
#include <atomic>
#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <new>
#include <stdexcept>
#include <string>

namespace {
struct Owner {
    std::shared_ptr<pp::tun::Session> current;
    uint32_t id = 0;
    bool deliveryUnknown = false, settling = false;
    bool stopped = true, stopPending = false, sendPending = false, closing = false;
};
using Holder = std::shared_ptr<Owner>;
std::atomic<uint64_t> nextId{1};
struct Work {
    Holder owner;
    std::shared_ptr<pp::tun::Session> session;
    std::string marker, result, error;
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    bool stop = false;
};

napi_value Fail(napi_env env, const char *message)
{
    napi_throw_error(env, "TUN_ECHO", message);
    return nullptr;
}
napi_value Text(napi_env env, const std::string &text)
{
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, text.c_str(), text.size(), &value) != napi_ok) return nullptr;
    return value;
}
Holder Read(napi_env env, napi_callback_info info, size_t &argc, napi_value *args)
{
    void *data = nullptr;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, &data) != napi_ok || !data) return {};
    return *static_cast<Holder *>(data);
}
bool Integer(napi_env env, napi_value value, uint32_t &out, bool zero)
{
    double number;
    if (napi_get_value_double(env, value, &number) != napi_ok || !std::isfinite(number) ||
        std::trunc(number) != number || number < (zero ? 0 : 1) || number > INT32_MAX) return false;
    out = static_cast<uint32_t>(number);
    return true;
}
bool Marker(napi_env env, napi_value value, std::string &out)
{
    size_t size = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || size != 36) return false;
    char buffer[37];
    if (napi_get_value_string_utf8(env, value, buffer, sizeof(buffer), &size) != napi_ok || size != 36) return false;
    out.assign(buffer, size);
    for (size_t i = 0; i < size; ++i) {
        if (i == 8 || i == 13 || i == 18 || i == 23) { if (out[i] != '-') return false; }
        else if (!((out[i] >= '0' && out[i] <= '9') || (out[i] >= 'a' && out[i] <= 'f'))) return false;
    }
    return true;
}

void Cleanup(void *data)
{
    std::unique_ptr<Holder> holder(static_cast<Holder *>(data));
    (*holder)->closing = true;
    // Last-resort environment teardown owns no ArkTS values. Normal stop uses
    // the asynchronous work below; the engine bounds wake/poll during teardown.
    if ((*holder)->current) {
        try { (*holder)->current->Stop(); } catch (...) { /* No ArkTS environment remains. */ }
    }
}
void Execute(napi_env, void *data)
{
    auto *work = static_cast<Work *>(data);
    try {
        if (work->stop) {
            work->session->Stop();
            work->result = work->session->Snapshot();
        } else {
            work->result = pp::tun::SendFixture(work->marker);
        }
    } catch (const std::exception &error) { work->error = error.what(); }
}
void Complete(napi_env env, napi_status status, void *data)
{
    std::unique_ptr<Work> work(static_cast<Work *>(data));
    if (env) napi_delete_async_work(env, work->work);
    if (work->stop) {
        work->owner->stopPending = false;
        work->owner->stopped = status == napi_ok && work->error.empty() && work->session->Released();
    } else work->owner->sendPending = false;
    if (!env || work->owner->closing) return;
    work->owner->settling = true;
    const bool success = status == napi_ok && work->error.empty();
    napi_value value = Text(env, success ? work->result :
        (work->error.empty() ? "TUN work cancelled; completion unconfirmed" : work->error));
    if (!value) {
        bool pending = false;
        if (napi_is_exception_pending(env, &pending) == napi_ok && pending)
            napi_get_and_clear_last_exception(env, &value);
        if (!value) napi_get_undefined(env, &value);
        // No settlement has consumed this token yet; allocation failure rejects once.
        if (!value || napi_reject_deferred(env, work->deferred, value) != napi_ok) {
            work->owner->deliveryUnknown = true;
            Fail(env, "TUN failure delivery is unconfirmed");
        }
        work->owner->settling = false;
        return;
    }
    const napi_status result = success ? napi_resolve_deferred(env, work->deferred, value) :
                                        napi_reject_deferred(env, work->deferred, value);
    if (result != napi_ok) {
        work->owner->deliveryUnknown = true;
        Fail(env, "TUN result delivery is unconfirmed");
    }
    work->owner->settling = false;
}
napi_value Queue(napi_env env, std::unique_ptr<Work> work)
{
    napi_value name = Text(env, "TunEchoWork"), reason = Text(env, "Cannot queue TUN work");
    if (!name || !reason || napi_create_async_work(env, nullptr, name, Execute, Complete,
        work.get(), &work->work) != napi_ok) return Fail(env, "Cannot prepare TUN work");
    napi_value promise = nullptr;
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Fail(env, "Cannot create TUN promise");
    }
    if (napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        work->owner->settling = true;
        if (napi_reject_deferred(env, work->deferred, reason) != napi_ok) {
            work->owner->deliveryUnknown = true;
            Fail(env, "TUN queue failure delivery unconfirmed");
        }
        work->owner->settling = false;
        return promise;
    }
    if (work->stop) work->owner->stopPending = true;
    else work->owner->sendPending = true;
    work.release();
    return promise;
}
napi_value Start(napi_env env, napi_callback_info info)
{
    size_t argc = 4;
    napi_value args[4];
    auto owner = Read(env, info, argc, args);
    uint32_t fd, watchPort = 0;
    std::string marker;
    if (!owner || (argc != 2 && argc != 3) || !Integer(env, args[0], fd, true) || !Marker(env, args[1], marker))
        return Fail(env, "Expected owned nonnegative fd and lowercase UUID marker");
    if (argc == 3 && (!Integer(env, args[2], watchPort, false) || watchPort > 65535))
        return Fail(env, "Expected TCP watch port");
    if (owner->closing || owner->settling || owner->deliveryUnknown || !owner->stopped || owner->stopPending) return Fail(env, "Previous TUN reader is not stopped");
    const uint64_t id = nextId.fetch_add(1);
    if (id > INT32_MAX) return Fail(env, "TUN IDs exhausted");
    napi_value result = nullptr;
    if (napi_create_uint32(env, static_cast<uint32_t>(id), &result) != napi_ok) return Fail(env, "Cannot create TUN ID");
    try {
        owner->current = pp::tun::Session::Start(static_cast<int>(fd), marker, static_cast<uint16_t>(watchPort));
    }
    catch (const std::exception &error) { return Fail(env, error.what()); }
    owner->id = static_cast<uint32_t>(id);
    owner->stopped = false;
    return result;
}
napi_value Snapshot(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    auto owner = Read(env, info, argc, args);
    uint32_t id;
    if (!owner || argc != 1 || !Integer(env, args[0], id, false) || id != owner->id || !owner->current)
        return Fail(env, "Unknown TUN session ID");
    try {
        napi_value value = Text(env, owner->current->Snapshot());
        return value ? value : Fail(env, "Cannot create TUN snapshot");
    }
    catch (const std::exception &error) { return Fail(env, error.what()); }
}
napi_value Watch(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    auto owner = Read(env, info, argc, args);
    uint32_t id;
    if (!owner || argc != 1 || !Integer(env, args[0], id, false) || id != owner->id || !owner->current)
        return Fail(env, "Unknown TUN session ID");
    try {
        napi_value value = Text(env, owner->current->WatchSnapshot());
        return value ? value : Fail(env, "Cannot create TUN watch snapshot");
    }
    catch (const std::exception &error) { return Fail(env, error.what()); }
}
napi_value Stop(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    auto owner = Read(env, info, argc, args);
    uint32_t id;
    if (!owner || argc != 1 || !Integer(env, args[0], id, false) || id != owner->id || !owner->current)
        return Fail(env, "Unknown TUN session ID");
    if (owner->stopPending || owner->closing || owner->settling) return Fail(env, "TUN stop already pending or environment closing");
    owner->current->Cancel();
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    if (!work) return Fail(env, "Cannot allocate TUN stop work; reader cancelled");
    work->owner = owner; work->session = owner->current; work->stop = true;
    return Queue(env, std::move(work));
}
napi_value Send(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    auto owner = Read(env, info, argc, args);
    std::string marker;
    if (!owner || argc != 1 || !Marker(env, args[0], marker)) return Fail(env, "Expected lowercase UUID marker");
    if (owner->sendPending || owner->closing || owner->settling || owner->deliveryUnknown) return Fail(env, "UDP fixture already pending or environment closing");
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    if (!work) return Fail(env, "Cannot allocate UDP fixture work");
    work->owner = owner; work->marker = marker;
    return Queue(env, std::move(work));
}
}

bool RegisterTunEcho(napi_env env, napi_value exports)
{
    auto holder = new (std::nothrow) Holder;
    if (!holder) return false;
    try { *holder = std::make_shared<Owner>(); }
    catch (...) { delete holder; return false; }
    if (napi_add_env_cleanup_hook(env, Cleanup, holder) != napi_ok) { delete holder; return false; }
    napi_property_descriptor properties[] = {
        {"tunEchoStart", nullptr, Start, nullptr, nullptr, nullptr, napi_default, holder},
        {"tunEchoSnapshot", nullptr, Snapshot, nullptr, nullptr, nullptr, napi_default, holder},
        {"tunEchoWatch", nullptr, Watch, nullptr, nullptr, nullptr, napi_default, holder},
        {"tunEchoStop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default, holder},
        {"tunEchoSend", nullptr, Send, nullptr, nullptr, nullptr, napi_default, holder}
    };
    return napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) == napi_ok;
}
