#pragma once

#include "napi/native_api.h"

// Observes a descriptor in the calling Extension process without taking ownership.
napi_value InspectVpnFd(napi_env env, napi_callback_info info);
