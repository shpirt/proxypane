#include "tsfn_gate.h"
#include <cassert>
#include <chrono>
#include <future>

using namespace std::chrono_literals;
using proxypane::TsfnGate;

// Exercise the actual gate with controlled N-API outcomes, without a JS event loop.
struct napi_threadsafe_function__ {
    napi_status status = napi_ok;
    int calls = 0, releases = 0;
    napi_threadsafe_function_release_mode mode = napi_tsfn_release;
    std::promise<void> entered, resume;
    bool hold = false;
};

napi_status napi_call_threadsafe_function(napi_threadsafe_function fn, void *, napi_threadsafe_function_call_mode mode)
{
    assert(mode == napi_tsfn_nonblocking);
    ++fn->calls;
    return fn->status;
}

napi_status napi_release_threadsafe_function(napi_threadsafe_function fn, napi_threadsafe_function_release_mode mode)
{
    ++fn->releases;
    fn->mode = mode;
    if (fn->hold) {
        fn->entered.set_value();
        fn->resume.get_future().wait();
    }
    return napi_ok;
}

int main()
{
    {
        napi_threadsafe_function__ fn;
        TsfnGate gate;
        gate.SetFunction(&fn);
        fn.status = napi_queue_full;
        assert(!gate.Dispatch(nullptr));
        fn.status = napi_ok;
        assert(gate.Dispatch(nullptr));
        fn.status = napi_closing;
        assert(!gate.Dispatch(nullptr));
        gate.Release(napi_tsfn_abort);
        assert(!gate.Dispatch(nullptr) && fn.calls == 3 && fn.releases == 0);
    }
    {
        napi_threadsafe_function__ fn;
        TsfnGate gate;
        gate.SetFunction(&fn);
        gate.Release(napi_tsfn_abort);
        gate.Release(napi_tsfn_release);
        assert(!gate.Dispatch(nullptr) && fn.calls == 0);
        assert(fn.releases == 1 && fn.mode == napi_tsfn_abort);
    }
    {
        napi_threadsafe_function__ fn;
        TsfnGate gate;
        gate.SetFunction(&fn);
        gate.Finalized();
        gate.Release(napi_tsfn_abort);
        assert(fn.releases == 0 && !gate.Dispatch(nullptr) && fn.calls == 0);
    }
    {
        napi_threadsafe_function__ fn;
        TsfnGate gate;
        gate.SetFunction(&fn);
        fn.hold = true;
        auto release = std::async(std::launch::async, [&] { gate.Release(napi_tsfn_release); });
        fn.entered.get_future().wait();
        std::promise<void> started;
        auto finalize = std::async(std::launch::async, [&] {
            started.set_value();
            gate.Finalized();
        });
        started.get_future().wait();
        assert(finalize.wait_for(50ms) == std::future_status::timeout);
        fn.resume.set_value();
        release.get();
        finalize.get();
        gate.Release(napi_tsfn_abort);
        assert(fn.releases == 1 && fn.mode == napi_tsfn_release);
    }
}
