// Isolated application probe only; never registered in the product bridge.
#include "napi/native_api.h"
#include <memory>
#include <string>
#define PP_OWNER_NAPI
#include "owner_device.c"

namespace {
struct Work { napi_async_work work{}; napi_deferred deferred{}; std::string directory; char output[256]{}; };
void Execute(napi_env, void *data) {
    auto *work = static_cast<Work *>(data);
    run_owner_probe(work->directory.data(), work->output, sizeof(work->output));
}
void Complete(napi_env env, napi_status status, void *data) {
    std::unique_ptr<Work> work(static_cast<Work *>(data));
    napi_delete_async_work(env, work->work);
    napi_value value = nullptr;
    if (status != napi_ok || napi_create_string_utf8(env, work->output, NAPI_AUTO_LENGTH, &value) != napi_ok) {
        napi_get_undefined(env, &value);
        napi_reject_deferred(env, work->deferred, value);
    } else {
        napi_resolve_deferred(env, work->deferred, value);
    }
}
napi_value Run(napi_env env, napi_callback_info info) {
    size_t argc = 1, length = 0;
    napi_value argument = nullptr;
    char directory[1024];
    if (napi_get_cb_info(env, info, &argc, &argument, nullptr, nullptr) != napi_ok || argc != 1 ||
        napi_get_value_string_utf8(env, argument, directory, sizeof(directory), &length) != napi_ok ||
        length == 0 || length >= sizeof(directory) - 1) {
        napi_throw_error(env, nullptr, "invalid directory"); return nullptr;
    }
    auto work = std::make_unique<Work>();
    work->directory.assign(directory, length);
    napi_value name = nullptr, promise = nullptr;
    if (napi_create_string_utf8(env, "OwnerProbe", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok) {
        napi_throw_error(env, nullptr, "cannot prepare probe"); return nullptr;
    }
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
        napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        napi_throw_error(env, nullptr, "cannot queue probe"); return nullptr;
    }
    work.release(); return promise;
}
napi_value Init(napi_env env, napi_value exports) {
    napi_property_descriptor property = {"runOwnerProbe", nullptr, Run, nullptr, nullptr, nullptr, napi_default, nullptr};
    napi_define_properties(env, exports, 1, &property);
    return exports;
}
napi_module module = {1, 0, nullptr, Init, "proxypane", nullptr, {0}};
}
extern "C" __attribute__((constructor)) void RegisterOwnerProbe() { napi_module_register(&module); }
