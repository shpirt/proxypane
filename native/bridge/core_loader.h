#pragma once

#include <atomic>
#include <mutex>

namespace proxypane {
// One instance per bridge process, never per N-API environment or VPN session.
// Loading may run library constructors. Only publish a complete table, and retain
// the library even on failure: unloading cannot reset a Go runtime.
template <typename Api>
class CoreLoader {
public:
    using Resolve = bool (*)(Api &);
    explicit CoreLoader(Resolve resolve) : resolve_(resolve) {}

    enum class State { Idle, Loading, Ready, Failed };
    State Status() const { return state_.load(); }

    bool Ensure()
    {
        // Fail a recursive request from the loader thread instead of waiting on itself.
        static thread_local const CoreLoader *loading = nullptr;
        if (loading == this) return false;
        std::call_once(once_, [this]() {
            loading = this;
            state_.store(State::Loading);
            Api candidate{};
            const bool ok = resolve_(candidate);
            if (ok) api_ = candidate;
            state_.store(ok ? State::Ready : State::Failed);
            loading = nullptr;
        });
        return Status() == State::Ready;
    }

    const Api *Ready() const { return Status() == State::Ready ? &api_ : nullptr; }

private:
    Resolve resolve_;
    std::once_flag once_;
    std::atomic<State> state_{State::Idle};
    Api api_{};
};
} // namespace proxypane
