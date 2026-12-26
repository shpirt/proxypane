#pragma once
#include "napi/native_api.h"

// Registers the process's single core session API. The module owns the cleanup hook.
bool RegisterSession(napi_env env, napi_value exports);
void CleanupSession(napi_env environment);

// Shared by every N-API environment in this process. No unbind operation.
bool IsCoreBound();
