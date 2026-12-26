// Test-only addon that drives the fake core library shared with the bridge addon.
#include "napi/native_api.h"
#include <cstdint>

extern "C" {
void FakeBoxConfigure(int startMode, int closeMode, int dialsDuringStart, int dialFd, bool gate);
void FakeBoxConfigureProbe(bool gate);
void FakeBoxOpenGate();
uint32_t FakeBoxDial(int32_t fd);
bool FakeBoxDialResult(uint32_t id, int32_t *result);
void FakeBoxState(char *buffer, int32_t length);
}

namespace {
int32_t Int(napi_env env, napi_value value)
{
    int32_t out = 0;
    napi_get_value_int32(env, value, &out);
    return out;
}
napi_value Configure(napi_env env, napi_callback_info info)
{
    size_t argc = 5;
    napi_value args[5];
    bool gate = false;
    napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
    napi_get_value_bool(env, args[4], &gate);
    FakeBoxConfigure(Int(env, args[0]), Int(env, args[1]), Int(env, args[2]), Int(env, args[3]), gate);
    return nullptr;
}
napi_value OpenGate(napi_env, napi_callback_info)
{
    FakeBoxOpenGate();
    return nullptr;
}
napi_value ConfigureProbe(napi_env env, napi_callback_info info)
{
    size_t argc = 1;
    napi_value arg;
    bool gate = false;
    napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr);
    napi_get_value_bool(env, arg, &gate);
    FakeBoxConfigureProbe(gate);
    return nullptr;
}
napi_value Dial(napi_env env, napi_callback_info info)
{
    size_t argc = 1;
    napi_value arg, result;
    napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr);
    napi_create_uint32(env, FakeBoxDial(Int(env, arg)), &result);
    return result;
}
napi_value DialResult(napi_env env, napi_callback_info info)
{
    size_t argc = 1;
    napi_value arg, result;
    uint32_t id = 0;
    int32_t code = 0;
    napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr);
    napi_get_value_uint32(env, arg, &id);
    if (!FakeBoxDialResult(id, &code)) napi_get_null(env, &result);
    else napi_create_int32(env, code, &result);
    return result;
}
napi_value State(napi_env env, napi_callback_info)
{
    char buffer[8192]; // Includes the most recent network snapshot (up to 4096 bytes).
    napi_value result;
    FakeBoxState(buffer, sizeof(buffer));
    napi_create_string_utf8(env, buffer, NAPI_AUTO_LENGTH, &result);
    return result;
}
napi_value Init(napi_env env, napi_value exports)
{
    napi_property_descriptor properties[] = {
        {"configure", nullptr, Configure, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"configureProbe", nullptr, ConfigureProbe, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"openGate", nullptr, OpenGate, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"dial", nullptr, Dial, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"dialResult", nullptr, DialResult, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"state", nullptr, State, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
    return exports;
}
napi_module g_module = {1, 0, nullptr, Init, "fakebox", nullptr, {0}};
} // namespace

extern "C" __attribute__((constructor)) void RegisterFakeBox(void) { napi_module_register(&g_module); }
