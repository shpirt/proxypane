#include "napi/native_api.h"
#include "hilog/log.h"
#include "libppsingbox.h"
#include <atomic>
#include <memory>
#include <new>

namespace {
std::atomic<bool> requested{false};
struct Work {
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
    int32_t result = -1;
};

void Execute(napi_env, void *data)
{
    auto *work = static_cast<Work *>(data);
    OH_LOG_Print(LOG_APP, LOG_INFO, 0x0000, "SingBoxProbe", "CheckConfig begin");
    work->result = PpSingBoxCheckFixture();
    OH_LOG_Print(LOG_APP, LOG_INFO, 0x0000, "SingBoxProbe", "CheckConfig returned %{public}d", work->result);
}

void Complete(napi_env env, napi_status status, void *data)
{
    // The completion owns the work; retire it before Promise settlement can
    // synchronously run ArkTS continuations. Never settle the token twice.
    std::unique_ptr<Work> work(static_cast<Work *>(data));
    napi_delete_async_work(env, work->work);
    napi_value value = nullptr;
    napi_status settled;
    if (status == napi_ok && napi_create_int32(env, work->result, &value) == napi_ok) {
        settled = napi_resolve_deferred(env, work->deferred, value);
    } else {
        bool pending = false;
        if (napi_is_exception_pending(env, &pending) == napi_ok && pending) {
            napi_get_and_clear_last_exception(env, &value);
        } else {
            napi_create_string_utf8(env, "Native configuration check did not complete", NAPI_AUTO_LENGTH, &value);
        }
        if (!value) {
            napi_throw_error(env, "SINGBOX_RESULT", "Cannot deliver configuration check failure");
            return;
        }
        settled = napi_reject_deferred(env, work->deferred, value);
    }
    if (settled != napi_ok) {
        napi_throw_error(env, "SINGBOX_SETTLEMENT", "Configuration check result delivery is unconfirmed");
    }
}

napi_value Check(napi_env env, napi_callback_info info)
{
    size_t argc = 1;
    napi_value arg = nullptr;
    if (napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok || argc != 0) {
        napi_throw_type_error(env, "SINGBOX_ARGUMENTS", "Fixed check accepts no arguments");
        return nullptr;
    }
    if (requested.exchange(true)) {
        napi_throw_error(env, "SINGBOX_ONCE", "Restart this probe process before another check");
        return nullptr;
    }
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    napi_value promise = nullptr, name = nullptr, queueError = nullptr;
    if (!work || napi_create_string_utf8(env, "SingBoxCheck", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_string_utf8(env, "Cannot queue configuration check", NAPI_AUTO_LENGTH, &queueError) != napi_ok ||
        napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok) {
        napi_throw_error(env, "SINGBOX_WORK", "Cannot prepare configuration check");
        return nullptr;
    }
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok) {
        napi_delete_async_work(env, work->work);
        napi_throw_error(env, "SINGBOX_PROMISE", "Cannot create configuration check promise");
        return nullptr;
    }
    if (napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        if (napi_reject_deferred(env, work->deferred, queueError) != napi_ok) {
            napi_throw_error(env, "SINGBOX_SETTLEMENT", "Queue failure delivery is unconfirmed");
        }
        return promise;
    }
    work.release(); // Complete now owns the context; no cancellation or unload API.
    return promise;
}

napi_value Init(napi_env env, napi_value exports)
{
    napi_property_descriptor descriptor = {
        "checkFixture", nullptr, Check, nullptr, nullptr, nullptr, napi_default, nullptr
    };
    if (napi_define_properties(env, exports, 1, &descriptor) != napi_ok) {
        napi_throw_error(env, "SINGBOX_EXPORT", "Cannot register configuration check");
        return nullptr;
    }
    OH_LOG_Print(LOG_APP, LOG_INFO, 0x0000, "SingBoxProbe", "Native module initialized");
    return exports;
}
napi_module module = {1, 0, nullptr, Init, "nativeprobe", nullptr, {0}};
}

extern "C" __attribute__((constructor)) void RegisterSingBoxProbe()
{
    napi_module_register(&module);
}
