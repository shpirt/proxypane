#pragma once

#include "napi/native_api.h"

// Observes a descriptor in the calling Extension process without taking ownership.
napi_value InspectVpnFd(napi_env env, napi_callback_info info);

// Reads SO_PEERCRED from a borrowed connected AF_UNIX socket (read-only, no
// ownership). JSON v1: pid, uid, gid, errno; ids are -1 when errno != 0.
napi_value PeerCredentials(napi_env env, napi_callback_info info);

// Test-only: SIGKILL the calling process (no cleanup runs), emulating kill -9.
napi_value KillSelf(napi_env env, napi_callback_info info);

// Test-only: shutdown(fd, SHUT_RDWR) on a borrowed socket; never closes it.
// Returns 0 or errno.
napi_value ShutdownSocket(napi_env env, napi_callback_info info);

// Test-only slow consumer: connects to an AF_UNIX path, writes one line and
// never reads. Returns the number of held connections; close releases them all.
napi_value StuckClientOpen(napi_env env, napi_callback_info info);
napi_value StuckClientClose(napi_env env, napi_callback_info info);
