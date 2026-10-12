#pragma once
#include "napi/native_api.h"

// Registers sessionStart/Cancel/Stop/Drain/Settle/Snapshot (the process's single core session) and
// this environment's cleanup hook.
bool RegisterSession(napi_env env, napi_value exports);
