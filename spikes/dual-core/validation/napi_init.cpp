#include "napi/native_api.h"
#include <atomic>
#include <cstdint>
#include <dlfcn.h>
#include <limits.h>

namespace {
napi_value Run(napi_env env, napi_callback_info info)
{
    static std::atomic<bool> started{false};
    napi_value arg = nullptr;
    size_t argc = 1, length = 0;
    char dir[PATH_MAX]{}, report[1024]{};
    if (napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok || argc != 1 ||
        napi_get_value_string_utf8(env, arg, dir, sizeof(dir), &length) != napi_ok ||
        !length || length >= sizeof(dir) - 1 || started.exchange(true)) {
        napi_throw_error(env, nullptr, "invalid invocation");
        return nullptr;
    }
    auto handle = dlopen("libppvalidate.so", RTLD_NOW | RTLD_LOCAL);
    using Check = int32_t (*)(char *, char *, int32_t);
    auto check = handle ? reinterpret_cast<Check>(dlsym(handle, "PpValidateFixtures")) : nullptr;
    if (!check || check(dir, report, sizeof(report)) != 0) {
        napi_throw_error(env, nullptr, "probe failed");
        return nullptr;
    }
    napi_value result = nullptr;
    napi_create_string_utf8(env, report, NAPI_AUTO_LENGTH, &result);
    return result;
}

napi_value Init(napi_env env, napi_value exports)
{
    napi_property_descriptor desc = {"run", nullptr, Run, nullptr, nullptr, nullptr, napi_default, nullptr};
    return napi_define_properties(env, exports, 1, &desc) == napi_ok ? exports : nullptr;
}
napi_module module = {1, 0, nullptr, Init, "nativeprobe", nullptr, {0}};
}
extern "C" __attribute__((constructor)) void RegisterProbe() { napi_module_register(&module); }
