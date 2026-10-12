#include <atomic>
#include <cmath>
#include "go_session.h"
#include "tun_echo.h"
#include "tcp_probe.h"
#include "singbox_session.h"
#include "control_server.h"
#include <cstdint>
#include <cstdio>
#include <dirent.h>
#include <string>
#include <limits>
#include <unistd.h>
#include "hilog/log.h"
#include "napi/native_api.h"
#include "vpn_fd.h"

#if PP_GO_PROBE_ENABLED
#include "libppgoprobe.h"
#endif

namespace {
// Entries in a /proc/self directory, excluding "." and ".."; -1 when it cannot be read.
int64_t CountEntries(const char *path)
{
    DIR *dir = opendir(path);
    if (dir == nullptr) {
        return -1;
    }
    int64_t count = 0;
    while (const dirent *entry = readdir(dir)) {
        const std::string name = entry->d_name;
        if (name != "." && name != "..") {
            ++count;
        }
    }
    closedir(dir);
    return count;
}

// Test-only resource observation for repeated start/stop runs. The fd count includes the
// descriptor opendir holds while counting.
// VmRSS from /proc/self/status in KiB, or -1 when unreadable.
long ResidentKiB()
{
    FILE *file = fopen("/proc/self/status", "re");
    if (file == nullptr) return -1;
    char line[256];
    long value = -1;
    while (fgets(line, sizeof(line), file) != nullptr) {
        if (sscanf(line, "VmRSS: %ld kB", &value) == 1) break;
    }
    fclose(file);
    return value;
}

napi_value ProcessStats(napi_env env, napi_callback_info)
{
    const std::string json = "{\"version\":1,\"fds\":" + std::to_string(CountEntries("/proc/self/fd")) +
        ",\"threads\":" + std::to_string(CountEntries("/proc/self/task")) + ",\"rssKiB\":" +
        std::to_string(ResidentKiB()) + "}";
    napi_value result = nullptr;
    if (napi_create_string_utf8(env, json.c_str(), json.size(), &result) != napi_ok) {
        napi_throw_error(env, "NATIVE_RESULT_CREATE", "Cannot create process stats");
        return nullptr;
    }
    return result;
}

napi_value GetProbeMode(napi_env env, napi_callback_info)
{
#if PP_GO_PROBE_ENABLED
    const char *mode = "go";
#elif PP_SINGBOX_ENABLED
    const char *mode = "singbox";
#else
    const char *mode = "native-only";
#endif
    napi_value result = nullptr;
    if (napi_create_string_utf8(env, mode, NAPI_AUTO_LENGTH, &result) != napi_ok) {
        napi_throw_error(env, "PROBE_MODE_CREATE", "Cannot create probe mode");
        return nullptr;
    }
    return result;
}

napi_value GoAdd(napi_env env, napi_callback_info info)
{
#if !PP_GO_PROBE_ENABLED
    (void)info;
    napi_throw_error(env, "GO_PROBE_DISABLED", "Go probe is not enabled in this build");
    return nullptr;
#else
    size_t argc = 3;
    napi_value args[3] = {nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok) {
        napi_throw_error(env, "GO_ARGUMENT_READ", "Cannot read Go probe arguments");
        return nullptr;
    }
    if (argc != 2) {
        napi_throw_type_error(env, "GO_ARGUMENT_COUNT", "goAdd requires exactly two numbers");
        return nullptr;
    }
    int32_t values[2] = {0, 0};
    for (size_t index = 0; index < 2; ++index) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, args[index], &type) != napi_ok || type != napi_number) {
            napi_throw_type_error(env, "GO_ARGUMENT_TYPE", "goAdd requires number arguments");
            return nullptr;
        }
        double value = 0;
        if (napi_get_value_double(env, args[index], &value) != napi_ok) {
            napi_throw_error(env, "GO_ARGUMENT_READ", "Cannot read Go probe number");
            return nullptr;
        }
        if (!std::isfinite(value) || std::trunc(value) != value ||
            value < std::numeric_limits<int32_t>::min() || value > std::numeric_limits<int32_t>::max()) {
            napi_throw_range_error(env, "GO_ARGUMENT_RANGE", "goAdd requires finite int32 integers");
            return nullptr;
        }
        // Convert only after the double has passed every int32 range/integer check.
        if (napi_get_value_int32(env, args[index], &values[index]) != napi_ok) {
            napi_throw_error(env, "GO_ARGUMENT_READ", "Cannot convert validated Go probe integer");
            return nullptr;
        }
    }
    // All possible sums fit exactly in a JavaScript number (well within 2^53).
    const int64_t sum = PpGoAdd(values[0], values[1]);
    napi_value result = nullptr;
    if (napi_create_int64(env, sum, &result) != napi_ok) {
        napi_throw_error(env, "GO_RESULT_CREATE", "Cannot create Go probe result");
        return nullptr;
    }
    return result;
#endif
}

napi_value Add(napi_env env, napi_callback_info info)
{
    // A third slot detects extra arguments as well as missing arguments.
    size_t argc = 3;
    napi_value args[3] = {nullptr, nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok) {
        napi_throw_error(env, "NATIVE_ARGUMENT_READ", "Cannot read native arguments");
        return nullptr;
    }
    if (argc != 2) {
        napi_throw_type_error(env, "NATIVE_ARGUMENT_COUNT", "add requires exactly two numbers");
        return nullptr;
    }

    double values[2] = {0, 0};
    for (size_t index = 0; index < 2; ++index) {
        napi_valuetype type = napi_undefined;
        if (napi_typeof(env, args[index], &type) != napi_ok || type != napi_number) {
            napi_throw_type_error(env, "NATIVE_ARGUMENT_TYPE", "add requires number arguments");
            return nullptr;
        }
        if (napi_get_value_double(env, args[index], &values[index]) != napi_ok) {
            napi_throw_error(env, "NATIVE_ARGUMENT_READ", "Cannot read native number");
            return nullptr;
        }
        if (!std::isfinite(values[index])) {
            napi_throw_range_error(env, "NATIVE_ARGUMENT_RANGE", "add requires finite numbers");
            return nullptr;
        }
    }

    const double sum = values[0] + values[1];
    if (!std::isfinite(sum)) {
        napi_throw_range_error(env, "NATIVE_RESULT_RANGE", "Native sum is not finite");
        return nullptr;
    }
    napi_value result = nullptr;
    if (napi_create_double(env, sum, &result) != napi_ok) {
        napi_throw_error(env, "NATIVE_RESULT_CREATE", "Cannot create native result");
        return nullptr;
    }
    return result;
}

// Test-only: which module registration (ArkTS environment) in this process is being created or
// cleaned up, to see whether an Extension restart reuses the process or the environment.
std::atomic<intptr_t> g_envCount{0};
void EnvCleanup(void *data)
{
    OH_LOG_Print(LOG_APP, LOG_ERROR, 0x0D00, "VpnEnv", "env cleanup pid=%{public}d env=%{public}ld fds=%{public}lld box=%{public}s",
                 getpid(), static_cast<long>(reinterpret_cast<intptr_t>(data)),
                 static_cast<long long>(CountEntries("/proc/self/fd")), SingBoxSnapshot().c_str());
}

napi_value Init(napi_env env, napi_value exports)
{
    const intptr_t index = ++g_envCount;
    OH_LOG_Print(LOG_APP, LOG_ERROR, 0x0D00, "VpnEnv", "env init pid=%{public}d env=%{public}ld", getpid(),
                 static_cast<long>(index));
    if (napi_add_env_cleanup_hook(env, EnvCleanup, reinterpret_cast<void *>(index)) != napi_ok) {
        napi_throw_error(env, "ENV_CLEANUP_HOOK", "Cannot register env cleanup hook");
        return nullptr;
    }
    napi_property_descriptor properties[] = {
        {"add", nullptr, Add, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getProbeMode", nullptr, GetProbeMode, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"goAdd", nullptr, GoAdd, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"inspectVpnFd", nullptr, InspectVpnFd, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"peerCredentials", nullptr, PeerCredentials, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"killSelf", nullptr, KillSelf, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"processStats", nullptr, ProcessStats, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"shutdownSocket", nullptr, ShutdownSocket, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stuckClientOpen", nullptr, StuckClientOpen, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stuckClientClose", nullptr, StuckClientClose, nullptr, nullptr, nullptr, napi_default, nullptr}
    };
    if (napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) != napi_ok) {
        napi_throw_error(env, "NATIVE_EXPORT", "Cannot register native probe");
        return nullptr;
    }
    if (!RegisterGoSession(env, exports)) {
        napi_throw_error(env, "GO_SESSION_EXPORT", "Cannot register Go session probe");
        return nullptr;
    }
    if (!RegisterTunEcho(env, exports)) {
        napi_throw_error(env, "TUN_ECHO_EXPORT", "Cannot register TUN echo probe");
        return nullptr;
    }
    if (!RegisterControlServer(env, exports)) {
        napi_throw_error(env, "CONTROL_SERVER_EXPORT", "Cannot register control server");
        return nullptr;
    }
    if (!RegisterSingBox(env, exports)) {
        napi_throw_error(env, "SINGBOX_EXPORT", "Cannot register sing-box session");
        return nullptr;
    }
    if (!RegisterTcpProbe(env, exports)) {
        napi_throw_error(env, "TCP_PROBE_EXPORT", "Cannot register TCP probe");
        return nullptr;
    }
    return exports;
}

napi_module probeModule = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = nullptr,
    .nm_register_func = Init,
    .nm_modname = "nativeprobe",
    .nm_priv = nullptr,
    .reserved = {0}
};
} // namespace

extern "C" __attribute__((constructor)) void RegisterNativeProbeModule()
{
    napi_module_register(&probeModule);
}
