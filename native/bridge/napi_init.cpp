// Node-API entry of the ProxyPane native bridge (libproxypane.so). Exactly one core adapter is
// compiled in, chosen at build time from config/cores.json; the bridge never branches on the core.
#include "napi/native_api.h"
#include "control_server.h"
#include "core_adapter.h"
#include "core_handoff.h"
#include "session/session_napi.h"

#include <atomic>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <memory>
#include <net/if.h>
#include <new>
#include <string>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

namespace {
// One packaged adapter. Only its exact identity can move unbound -> bound.
// An invalid request never changes an existing binding or obtains a library path.
std::atomic<bool> bound{false};

bool Matches(napi_env env, napi_value value, const char *expected)
{
    napi_value text = nullptr;
    bool equal = false;
    return napi_create_string_utf8(env, expected, NAPI_AUTO_LENGTH, &text) == napi_ok &&
           napi_strict_equals(env, value, text, &equal) == napi_ok && equal;
}

napi_value BindCore(napi_env env, napi_callback_info info)
{
    size_t argc = 4;
    napi_value args[4];
    const bool match = napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) == napi_ok && argc == 3 &&
        Matches(env, args[0], PpCoreId()) && Matches(env, args[1], PpCoreFamilyId()) && Matches(env, args[2], PpCoreAbi());
    if (match) bound.store(true);
    napi_value result = nullptr;
    napi_get_boolean(env, match, &result);
    return result;
}

// Read only the interface used by HarmonyTrafficSampler. Never borrow or close the core's TUN fd.
const char *ReadTunnelState()
{
#ifdef SOCK_CLOEXEC
    const int probe = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
#else
    // Darwin host tests use an SDK without the atomic socket flag.
    const int probe = socket(AF_INET, SOCK_DGRAM, 0);
    if (probe >= 0 && fcntl(probe, F_SETFD, FD_CLOEXEC) < 0) {
        close(probe);
        return "unknown";
    }
#endif
    if (probe < 0) {
        return "unknown";
    }
    struct ifreq request {};
    std::memcpy(request.ifr_name, "vpn-tun", sizeof("vpn-tun"));
    const int result = ioctl(probe, SIOCGIFFLAGS, &request);
    const int error = errno;
    close(probe);
    if (result < 0) {
        return error == ENODEV || error == ENXIO ? "missing" : "unknown";
    }
    return (request.ifr_flags & IFF_UP) != 0 ? "up" : "down";
}

napi_value TunnelState(napi_env env, napi_callback_info)
{
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, ReadTunnelState(), NAPI_AUTO_LENGTH, &value) != napi_ok) {
        napi_throw_error(env, "TUNNEL_STATE", "Cannot create tunnel state");
        return nullptr;
    }
    return value;
}

napi_value CoreInfo(napi_env env, napi_callback_info)
{
    // linked is legacy capability eligibility, not proof of a loaded runtime.
    const std::string state = PpCoreLoadState();
    const std::string text = std::string("{\"version\":1,\"coreId\":\"") + PpCoreId() + "\",\"familyId\":\"" +
        PpCoreFamilyId() + "\",\"abi\":\"" + PpCoreAbi() + "\",\"linked\":" +
        (state == "failed" ? "false" : "true") + ",\"bound\":" + (IsCoreBound() ? "true" : "false") +
        ",\"loadState\":\"" + state + "\"}";
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, text.c_str(), text.size(), &value) != napi_ok) {
        napi_throw_error(env, "CORE_INFO", "Cannot create core info");
        return nullptr;
    }
    return value;
}

napi_value EnsureBoundCore(napi_env env, napi_callback_info)
{
    napi_value result = nullptr;
    napi_get_boolean(env, IsCoreBound() && PpCoreEnsureLoaded(), &result);
    return result;
}

// HarmonyOS keys cleanup hooks by data pointer. Do not share the env pointer with other registrations.
struct BridgeEnvironment {
    napi_env env;
};

void Cleanup(void *data)
{
    std::unique_ptr<BridgeEnvironment> owner(static_cast<BridgeEnvironment *>(data));
    CleanupSession(owner->env);
    CleanupControlServer(owner->env);
}

napi_value Init(napi_env env, napi_value exports)
{
    napi_property_descriptor properties[] = {
        {"tunnelState", nullptr, TunnelState, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"bindCore", nullptr, BindCore, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"ensureBoundCore", nullptr, EnsureBoundCore, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"coreHandoff", nullptr, CoreHandoff, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"coreInfo", nullptr, CoreInfo, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    std::unique_ptr<BridgeEnvironment> owner(new (std::nothrow) BridgeEnvironment{env});
    if (!owner || napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) != napi_ok ||
        !RegisterControlServer(env, exports) || !RegisterSession(env, exports) ||
        napi_add_env_cleanup_hook(env, Cleanup, owner.get()) != napi_ok) {
        napi_throw_error(env, "BRIDGE_INIT", "Cannot register the native bridge");
    } else {
        owner.release();
    }
    return exports;
}
} // namespace

bool IsCoreBound() { return bound.load(); }

static napi_module g_module = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = nullptr,
    .nm_register_func = Init,
    .nm_modname = "proxypane",
    .nm_priv = nullptr,
    .reserved = {0},
};

extern "C" __attribute__((constructor)) void RegisterProxyPaneModule(void)
{
    napi_module_register(&g_module);
}
