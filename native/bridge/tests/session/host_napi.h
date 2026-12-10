// Host addon shim. Only the start-queue-failure scenario enables this fault.
#pragma once
#include <node_api.h>
#include <cstdlib>

inline napi_status QueueSessionTestWork(napi_env env, napi_async_work work)
{
    if (std::getenv("PP_TEST_FAIL_QUEUE_WORK")) return napi_generic_failure;
    return napi_queue_async_work(env, work);
}
#define napi_queue_async_work QueueSessionTestWork
