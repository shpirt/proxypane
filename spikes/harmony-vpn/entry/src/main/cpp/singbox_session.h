#pragma once
#include "napi/native_api.h"

// Registers boxStart/boxStop/boxProtectSettled/boxSnapshot in sing-box mode; no-op otherwise.
bool RegisterSingBox(napi_env env, napi_value exports);
