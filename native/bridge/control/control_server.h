#pragma once
#include "napi/native_api.h"

// Registers controlServerStart/Send/Close/Stop/Stats (Native AF_UNIX control transport).
bool RegisterControlServer(napi_env env, napi_value exports);
void CleanupControlServer(napi_env environment);
