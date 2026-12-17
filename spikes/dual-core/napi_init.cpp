#include "napi/native_api.h"
#include "hilog/log.h"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <dlfcn.h>
#include <link.h>
#include <thread>
#include <unistd.h>

namespace {
constexpr char BOX[] = "libppsingbox.so";
constexpr char MIHOMO[] = "libppmihomo.so";
constexpr int BUSY = -2;
std::atomic<int> binding{0};

int Mapped()
{
    int mask = 0;
    dl_iterate_phdr([](dl_phdr_info *info, size_t, void *data) {
        if (!info->dlpi_name) return 0;
        const char *slash = strrchr(info->dlpi_name, '/');
        const char *name = slash ? slash + 1 : info->dlpi_name;
        if (!strcmp(name, BOX)) *static_cast<int *>(data) |= 1;
        if (!strcmp(name, MIHOMO)) *static_cast<int *>(data) |= 2;
        return 0;
    }, &mask);
    return mask;
}

// First attempt wins, including failed resolution. Never unload a Go runtime.
int Load(int id, bool missing = false, bool badAbi = false)
{
    int zero = 0;
    if (!binding.compare_exchange_strong(zero, id)) return BUSY;
    void *handle = dlopen(id == 1 ? BOX : MIHOMO, RTLD_NOW | RTLD_LOCAL);
    if (!handle) return -3;
    if (id == 1) {
        auto metric = reinterpret_cast<int64_t (*)(int32_t)>(dlsym(handle, missing ? "PpAbsent" : "PpBoxMetric"));
        if (!metric) return -4;
        return metric(0) == 0 && metric(-1) == -1 ? 1 : -6;
    }
    auto abi = reinterpret_cast<int32_t (*)()>(dlsym(handle, "PpMihomoProbeABI"));
    if (!abi) return -4;
    if (abi() != (badAbi ? 2 : 1)) return -5;
    auto parse = reinterpret_cast<int32_t (*)()>(dlsym(handle, "PpMihomoProbe"));
    if (!parse) return -4;
    return parse() == 4321 ? 2 : -7;
}

napi_value Run(napi_env env, napi_callback_info info)
{
    napi_value arg = nullptr;
    size_t argc = 1;
    int32_t scenario = -1;
    if (napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok ||
        argc != 1 || napi_get_value_int32(env, arg, &scenario) != napi_ok || scenario < 0 || scenario > 5) {
        napi_throw_error(env, nullptr, "invalid probe");
        return nullptr;
    }
    const int before = Mapped();
    int a = 0, b = 0;
    if (scenario == 5) {
        std::thread first([&] { a = Load(1); });
        b = Load(2);
        first.join();
    } else if (scenario) {
        const int requested = scenario == 2 || scenario == 4 ? 2 : 1;
        a = Load(requested, scenario == 3, scenario == 4);
        b = Load(3 - requested);
    }
    const int after = Mapped();
    const int bound = binding.load();
    const bool ok = before == 0 && after == bound && (scenario == 0 ? !bound :
        scenario == 5 ? ((a == 1 && b == BUSY) || (a == BUSY && b == 2)) :
        b == BUSY && a == (scenario == 3 ? -4 : scenario == 4 ? -5 : scenario));
    OH_LOG_Print(LOG_APP, LOG_INFO, 0, "PPDual", "pid=%{public}d case=%{public}d before=%{public}d a=%{public}d b=%{public}d bound=%{public}d after=%{public}d ok=%{public}d",
                 getpid(), scenario, before, a, b, bound, after, ok ? 1 : 0);
    napi_value value = nullptr;
    napi_get_boolean(env, ok, &value);
    return value;
}

napi_value Init(napi_env env, napi_value exports)
{
    napi_property_descriptor desc = {"run", nullptr, Run, nullptr, nullptr, nullptr, napi_default, nullptr};
    return napi_define_properties(env, exports, 1, &desc) == napi_ok ? exports : nullptr;
}
napi_module module = {1, 0, nullptr, Init, "nativeprobe", nullptr, {0}};
}
extern "C" __attribute__((constructor)) void RegisterProbe() { napi_module_register(&module); }
