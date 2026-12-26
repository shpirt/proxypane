#pragma once
#include "napi/native_api.h"
#include <memory>
#include <mutex>
#include <new>
#include <utility>

namespace proxypane {
// HarmonyOS keys cleanup hooks by data pointer. Each registration needs its own
// key, even when multiple dispatchers (or other modules) share the same env.
inline bool RegisterTsfnCleanup(napi_env env, void (*cleanup)(napi_env))
{
    struct Hook {
        napi_env env;
        void (*cleanup)(napi_env);
    };
    auto run = [](void *data) {
        std::unique_ptr<Hook> hook(static_cast<Hook *>(data));
        hook->cleanup(hook->env);
    };
    std::unique_ptr<Hook> hook(new (std::nothrow) Hook{env, cleanup});
    if (!hook || napi_add_env_cleanup_hook(env, run, hook.get()) != napi_ok) return false;
    hook.release();
    return true;
}

// One producer reference, shared by all workers. Neither call waits for JS.
// Serialize finalization with the N-API calls themselves, not just the pointer lookup.
class TsfnGate {
public:
    void SetFunction(napi_threadsafe_function function)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        function_ = function;
    }

    bool Dispatch(void *data)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (!function_) return false;
        const auto status = napi_call_threadsafe_function(function_, data, napi_tsfn_nonblocking);
        // Queue saturation is transient. After closing even release is unsafe.
        if (status == napi_closing) function_ = nullptr;
        return status == napi_ok;
    }

    void Release(napi_threadsafe_function_release_mode mode)
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (function_) napi_release_threadsafe_function(std::exchange(function_, nullptr), mode);
    }

    void Finalized()
    {
        std::lock_guard<std::mutex> lock(mutex_);
        function_ = nullptr;
    }

private:
    std::mutex mutex_;
    napi_threadsafe_function function_ = nullptr;
};
} // namespace proxypane
