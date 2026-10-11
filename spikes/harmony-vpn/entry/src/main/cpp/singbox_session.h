#pragma once
#include <string>
#include "napi/native_api.h"

// Registers boxStart/boxStop/boxProtectSettled/boxSnapshot in sing-box mode; no-op otherwise.
bool RegisterSingBox(napi_env env, napi_value exports);
// Process-wide bridge snapshot JSON for diagnostics; "{}" when sing-box mode is off.
std::string SingBoxSnapshot();
