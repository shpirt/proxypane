#pragma once
#include "core_adapter.h"
#include "log_ring.h"
#include "protection_queue.h"
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>

namespace proxypane {
// Hands protection requests to the JS thread (a thread-safe function in the bridge).
class Dispatcher {
public:
    virtual ~Dispatcher() = default;
    // Enqueue only; never blocks. False once closed, released or finalized.
    virtual bool Dispatch(uint32_t id) = 0;
    // The owning environment is gone: refuse dispatches without touching its runtime objects.
    virtual void Close() = 0;
    // Drop the owner's reference; the finalizer reports through SessionOwner::DispatcherFinalized.
    virtual void Release() = 0;
};

// The core session of this process (docs/architecture.md, 平台回调与资源所有权). A process hosts at
// most one session: the first Claim latches the process, and so does any ArkTS environment exit;
// nothing clears the latch. The object is never destroyed, so core threads and late platform
// callbacks can always reach it; its queue and dispatcher are kept until the process ends.
class SessionOwner {
public:
    enum class Phase { Unclaimed, Starting, Running, Reloading, StartFailed, Stopping, CoreStopped, CoreFailed, Released };
    static constexpr int32_t kPlatformRejected = -6;
    struct Result {
        bool ok;
        const char *code; // Stable code for the JS error, e.g. "process_session_used".
        std::string detail;
    };
    struct JsonResult {
        bool ok;
        const char *code;
        std::string payload;
    };
    static SessionOwner &Process();

    // JS thread. Latches the process before acquiring anything; refuses every later session.
    Result Claim();
    // JS thread, after Claim. environment identifies the env whose exit closes the dispatcher.
    void Attach(std::shared_ptr<Dispatcher> dispatcher, const void *environment);
    // After Claim, when the start never reached the core. Closes the queue and releases any
    // attached dispatcher without waiting for its JS finalizer. The process stays claimed.
    void AbortStart(const char *code);
    // Worker thread. Installs the core callbacks and runs the blocking core start.
    Result RunStart(int32_t tunFd, std::string config, std::string workDir, PpCoreLogFn log);
    // Worker thread. Non-destructively validates config, then atomically closes and restarts
    // the core on the same TUN fd while preserving the process session and protection dispatcher.
    Result Reload(int32_t tunFd, std::string config, std::string workDir, PpCoreLogFn log);
    // Any thread. Refuses new and queued protection and wakes core threads waiting for it.
    // Delivered duplicates stay open until their platform call settles.
    void Cancel();
    // Worker thread. Closes protection, then the core. A core failure is kept: a retry asks the
    // core again, and uncertain cleanup keeps failing until the process ends.
    Result Stop();
    // Worker thread, after Stop succeeded. Waits until every protection worker returned and every
    // delivered duplicate settled, releases the dispatcher and waits for its finalizer. Each wait
    // is bounded; a timeout leaves everything owned and the call may be retried.
    Result Drain(std::chrono::milliseconds bound);

    // Core thread (the PpCoreProtectFn installed by RunStart).
    int32_t Protect(int32_t fd);
    // JS thread, inside the dispatcher's callback.
    int Deliver(uint32_t id);
    bool Settle(uint32_t id, bool protectedOk);
    void RecordCallFailure();
    // JS thread: the dispatcher's finalizer ran.
    void DispatcherFinalized();
    // Environment cleanup hook. Latches the process, records diagnostics and closes the dispatch
    // gate of that environment's dispatcher. Never closes the queue or a delivered duplicate and
    // never frees state: platform calls may still be in flight and the hook may not run at all.
    void EnvironmentExited(const void *environment);
    void RecordLog(int32_t level, const char *message);
    std::string PullLogs(uint64_t afterSeq, size_t limit) const;
    std::string Snapshot() const;
    JsonResult ListGroups(int32_t offset, int32_t limit);
    Result SelectNode(const std::string &groupId, const std::string &nodeId);
    JsonResult Probe(const std::string &requestJson);
    JsonResult Connections(const std::string &requestJson);
    Result CheckConfig(const std::string &config, const std::string &workDir);
    JsonResult GetMode();
    Result SetMode(const std::string &mode);
    Result ResetNetwork();
    Result SetLocalDns(const std::string &serversJson);
    Result Pause();
    Result Wake();

private:
    SessionOwner() = default;
    mutable std::mutex mutex_;
    std::condition_variable finalized_;
    LogRing logs_;
    Phase phase_ = Phase::Unclaimed;
    bool latched_ = false, cancelled_ = false, draining_ = false, probing_ = false;
    bool dispatcherReleased_ = false, dispatcherFinalized_ = false;
    std::unique_ptr<ProtectionQueue> queue_;     // Created by Claim; never reset.
    std::shared_ptr<Dispatcher> dispatcher_;     // Set by Attach; never reset.
    const void *environment_ = nullptr;
    uint64_t requests_ = 0, protected_ = 0, protectFailures_ = 0, delivered_ = 0, late_ = 0, callFailures_ = 0;
    uint64_t envExits_ = 0;
    Phase envExitPhase_ = Phase::Unclaimed;
    size_t envExitHeld_ = 0;
    std::string error_;
};
} // namespace proxypane
