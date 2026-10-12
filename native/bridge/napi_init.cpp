// Node-API entry of the ProxyPane native bridge (libproxypane.so). Exactly one core adapter is
// compiled in, chosen at build time from config/cores.json; the bridge never branches on the core.
#include "napi/native_api.h"
#include "control_server.h"
#include "core_adapter.h"
#include "session/session_napi.h"

#include <string>

namespace {
napi_value CoreInfo(napi_env env, napi_callback_info)
{
    // Bounded JSON describing the compiled-in core; values come from the adapter, not from input.
    const std::string text = std::string("{\"version\":1,\"coreId\":\"") + PpCoreId() + "\",\"familyId\":\"" +
        PpCoreFamilyId() + "\",\"abi\":\"" + PpCoreAbi() + "\",\"linked\":" +
        (PpCoreLinked() ? "true" : "false") + "}";
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, text.c_str(), text.size(), &value) != napi_ok) {
        napi_throw_error(env, "CORE_INFO", "Cannot create core info");
        return nullptr;
    }
    return value;
}

napi_value Init(napi_env env, napi_value exports)
{
    napi_property_descriptor properties[] = {
        {"coreInfo", nullptr, CoreInfo, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) != napi_ok ||
        !RegisterControlServer(env, exports) || !RegisterSession(env, exports)) {
        napi_throw_error(env, "BRIDGE_INIT", "Cannot register the native bridge");
    }
    return exports;
}
} // namespace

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
