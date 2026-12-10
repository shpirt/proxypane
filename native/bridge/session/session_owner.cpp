#include "session_owner.h"
#include "log_ring.h"
#include <new>
#include <utility>

namespace proxypane {
namespace {
int32_t ProtectFromCore(int32_t fd) noexcept
{
    try {
        return SessionOwner::Process().Protect(fd);
    } catch (...) {
        // The C core accepts a status code and must never proceed with an unprotected socket.
        return ProtectionQueue::kDispatchFailed;
    }
}

const char *PhaseName(SessionOwner::Phase phase)
{
    switch (phase) {
        case SessionOwner::Phase::Unclaimed: return "unclaimed";
        case SessionOwner::Phase::Starting: return "starting";
        case SessionOwner::Phase::Running: return "running";
        case SessionOwner::Phase::Reloading: return "reloading";
        case SessionOwner::Phase::StartFailed: return "start_failed";
        case SessionOwner::Phase::Stopping: return "stopping";
        case SessionOwner::Phase::CoreStopped: return "core_stopped";
        case SessionOwner::Phase::CoreFailed: return "core_failed";
        default: return "released";
    }
}

std::string Escape(const std::string &text)
{
    std::string out;
    for (char c : text.substr(0, 300)) {
        if (c == '"' || c == '\\') { out += '\\'; out += c; }
        else if (static_cast<unsigned char>(c) < 0x20) out += ' ';
        else out += c;
    }
    return out;
}
} // namespace

SessionOwner &SessionOwner::Process()
{
    static SessionOwner *owner = new SessionOwner; // Never destroyed: see the class comment.
    return *owner;
}

SessionOwner::Result SessionOwner::Claim()
{
    std::lock_guard<std::mutex> lock(mutex_);
    if (latched_) {
        return {false, phase_ == Phase::Unclaimed ? "process_environment_exited" : "process_session_used",
                "this Extension process cannot host another session; end it and start a new one"};
    }
    latched_ = true;
    phase_ = Phase::Starting;
    queue_.reset(new (std::nothrow) ProtectionQueue());
    if (!queue_) {
        phase_ = Phase::StartFailed;
        error_ = "allocation_failed";
        return {false, "allocation_failed", "cannot allocate the protection queue"};
    }
    return {true, "", ""};
}

void SessionOwner::Attach(std::shared_ptr<Dispatcher> dispatcher, const void *environment)
{
    std::lock_guard<std::mutex> lock(mutex_);
    dispatcher_ = std::move(dispatcher);
    environment_ = environment;
}

void SessionOwner::AbortStart(const char *code)
{
    std::shared_ptr<Dispatcher> dispatcher;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Starting) return;
        // No core worker ran. The JS caller may never have received a Promise to own.
        queue_->Close();
        phase_ = Phase::CoreStopped;
        dispatcher = dispatcher_;
        dispatcherReleased_ = dispatcher != nullptr;
        error_ = code;
    }
    // Finalization happens on the JS thread. Keep dispatcher_ alive and never wait here.
    if (dispatcher) dispatcher->Release();
}

SessionOwner::Result SessionOwner::RunStart(int32_t tunFd, std::string config, std::string workDir, PpCoreLogFn log)
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Starting) return {false, "start_rejected", "session not claimed"};
        if (!queue_ || !dispatcher_) {
            phase_ = Phase::StartFailed;
            return {false, "start_rejected", "session not attached"};
        }
    }
    PpCoreSetCallbacks(ProtectFromCore, log);
    std::string error;
    const bool started = PpCoreStart(tunFd, std::move(config), std::move(workDir), error);
    std::lock_guard<std::mutex> lock(mutex_);
    phase_ = started ? Phase::Running : Phase::StartFailed;
    if (started) return {true, "", ""};
    error_ = error;
    return {false, "core_start_failed", error};
}

SessionOwner::Result SessionOwner::Reload(int32_t tunFd, std::string config, std::string workDir, PpCoreLogFn log)
{
    ProtectionQueue *queue = nullptr;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) {
            return {false, "not_running", "session is not running"};
        }
        phase_ = Phase::Reloading;
        queue = queue_.get();
    }

    // Non-destructive validation before touching the running core.
    std::string checkError;
    if (!PpCoreCheckConfig(config, workDir, checkError)) {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (phase_ == Phase::Reloading) phase_ = Phase::Running;
        }
        std::string sanitized = SanitizeLogText(checkError.c_str());
        if (sanitized.size() > 256) sanitized.resize(256);
        return {false, "invalid_config", sanitized};
    }

    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (cancelled_) {
            if (phase_ == Phase::Reloading) phase_ = Phase::Running;
            return {false, "cancelled", "reload cancelled"};
        }
    }

    if (queue) queue->Suspend();
    std::string closeError;
    if (!PpCoreClose(closeError)) {
        if (queue) queue->Close();
        std::lock_guard<std::mutex> lock(mutex_);
        phase_ = Phase::CoreFailed;
        error_ = closeError;
        return {false, "core_cleanup_failed", closeError};
    }

    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (cancelled_) {
            phase_ = Phase::CoreStopped;
            error_ = "cancelled";
            // Close permanently outside the lock below.
            queue = queue_.get();
        } else {
            queue = nullptr;
        }
    }
    if (queue) {
        queue->Close();
        return {false, "cancelled", "reload cancelled"};
    }

    {
        std::lock_guard<std::mutex> lock(mutex_);
        queue = queue_.get();
    }
    if (queue) queue->Resume();
    PpCoreSetCallbacks(ProtectFromCore, log);
    std::string startError;
    const bool started = PpCoreStart(tunFd, std::move(config), std::move(workDir), startError);
    std::lock_guard<std::mutex> lock(mutex_);
    if (started) {
        phase_ = Phase::Running;
        return {true, "", ""};
    }
    phase_ = Phase::StartFailed;
    error_ = startError;
    return {false, "core_start_failed", startError};
}

void SessionOwner::Cancel()
{
    ProtectionQueue *queue;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        cancelled_ = true;
        queue = queue_.get();
    }
    if (queue) queue->Close();
}

SessionOwner::Result SessionOwner::Stop()
{
    ProtectionQueue *queue;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        switch (phase_) {
            case Phase::Unclaimed: case Phase::CoreStopped: case Phase::Released: return {true, "", ""};
            case Phase::Starting: return {false, "start_pending", "the core start has not returned"};
            case Phase::Reloading: return {false, "reload_pending", "a reload is already running"};
            case Phase::Stopping: return {false, "stop_pending", "a stop is already running"};
            default: break;
        }
        phase_ = Phase::Stopping;
        queue = queue_.get();
    }
    // Wake core threads waiting for protection before the core joins them in its close.
    if (queue) queue->Close();
    std::string error;
    const bool closed = PpCoreClose(error);
    std::lock_guard<std::mutex> lock(mutex_);
    phase_ = closed ? Phase::CoreStopped : Phase::CoreFailed;
    if (closed) return {true, "", ""};
    error_ = error;
    return {false, "core_cleanup_failed", error};
}

SessionOwner::Result SessionOwner::Drain(std::chrono::milliseconds bound)
{
    ProtectionQueue *queue;
    std::shared_ptr<Dispatcher> dispatcher;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ == Phase::Unclaimed || phase_ == Phase::Released) return {true, "", ""};
        if (phase_ != Phase::CoreStopped) return {false, "core_not_stopped", "stop the core before draining"};
        if (draining_) return {false, "drain_pending", "a drain is already running"};
        draining_ = true;
        queue = queue_.get();
        dispatcher = dispatcher_;
    }
    // A delivered duplicate stays owned until the platform settles it, however long that takes.
    if (queue && !queue->WaitDrained(bound)) {
        const size_t held = queue->HeldDuplicates();
        std::lock_guard<std::mutex> lock(mutex_);
        draining_ = false;
        return {false, "callbacks_pending", std::to_string(held) + " delivered duplicate(s) unsettled"};
    }
    // Drained: no worker can be inside Dispatch, and the closed queue admits no new request.
    if (dispatcher) {
        dispatcher->Release();
        std::lock_guard<std::mutex> lock(mutex_);
        dispatcherReleased_ = true;
    }
    std::unique_lock<std::mutex> lock(mutex_);
    draining_ = false;
    if (dispatcher && !finalized_.wait_for(lock, bound, [&] { return dispatcherFinalized_; })) {
        return {false, "dispatcher_pending", "the protection dispatcher has not finalized"};
    }
    phase_ = Phase::Released;
    return {true, "", ""};
}

int32_t SessionOwner::Protect(int32_t fd)
{
    ProtectionQueue *queue;
    std::shared_ptr<Dispatcher> dispatcher;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        ++requests_;
        queue = queue_.get();
        dispatcher = dispatcher_;
    }
    int32_t result = ProtectionQueue::kClosed;
    if (queue && dispatcher) result = queue->Protect(fd, [&](uint32_t id) { return dispatcher->Dispatch(id); });
    std::lock_guard<std::mutex> lock(mutex_);
    ++(result == 0 ? protected_ : protectFailures_);
    return result;
}

int SessionOwner::Deliver(uint32_t id)
{
    ProtectionQueue *queue;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        queue = queue_.get();
    }
    const int duplicate = queue ? queue->Deliver(id) : -1;
    if (duplicate >= 0) {
        std::lock_guard<std::mutex> lock(mutex_);
        ++delivered_;
    }
    return duplicate;
}

bool SessionOwner::Settle(uint32_t id, bool protectedOk)
{
    ProtectionQueue *queue;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        queue = queue_.get();
    }
    const bool accepted = queue && queue->Settle(id, protectedOk ? 0 : kPlatformRejected);
    if (!accepted) {
        std::lock_guard<std::mutex> lock(mutex_);
        ++late_;
    }
    return accepted;
}

void SessionOwner::RecordCallFailure()
{
    std::lock_guard<std::mutex> lock(mutex_);
    ++callFailures_;
}

void SessionOwner::DispatcherFinalized()
{
    std::lock_guard<std::mutex> lock(mutex_);
    dispatcherFinalized_ = true;
    finalized_.notify_all();
}

void SessionOwner::EnvironmentExited(const void *environment)
{
    ProtectionQueue *queue;
    std::shared_ptr<Dispatcher> orphaned;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        latched_ = true;
        ++envExits_;
        envExitPhase_ = phase_;
        queue = queue_.get();
        if (environment_ == environment) orphaned = dispatcher_;
    }
    const size_t held = queue ? queue->HeldDuplicates() : 0;
    if (orphaned) orphaned->Close();
    std::lock_guard<std::mutex> lock(mutex_);
    envExitHeld_ = held;
}

void SessionOwner::RecordLog(int32_t level, const char *message)
{
    logs_.Append(level, message);
}

std::string SessionOwner::PullLogs(uint64_t afterSeq, size_t limit) const
{
    return logs_.PullJson(afterSeq, limit);
}

std::string SessionOwner::Snapshot() const
{
    ProtectionQueue *queue;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        queue = queue_.get();
    }
    const size_t pending = queue ? queue->Pending() : 0, held = queue ? queue->HeldDuplicates() : 0;
    std::lock_guard<std::mutex> lock(mutex_);
    const char *dispatcher = !dispatcher_ ? "none" : dispatcherFinalized_ ? "finalized" :
        dispatcherReleased_ ? "released" : "attached";
    return std::string("{\"version\":1,\"phase\":\"") + PhaseName(phase_) + "\",\"latched\":" +
        (latched_ ? "true" : "false") + ",\"cancelled\":" + (cancelled_ ? "true" : "false") +
        ",\"dispatcher\":\"" + dispatcher + "\",\"pending\":" + std::to_string(pending) +
        ",\"heldDuplicates\":" + std::to_string(held) + ",\"requests\":" + std::to_string(requests_) +
        ",\"protected\":" + std::to_string(protected_) + ",\"protectFailures\":" + std::to_string(protectFailures_) +
        ",\"delivered\":" + std::to_string(delivered_) + ",\"late\":" + std::to_string(late_) +
        ",\"callFailures\":" + std::to_string(callFailures_) + ",\"envExits\":" + std::to_string(envExits_) +
        ",\"envExitPhase\":\"" + (envExits_ ? PhaseName(envExitPhase_) : "") +
        "\",\"envExitHeld\":" + std::to_string(envExitHeld_) + ",\"error\":\"" +
        Escape(SanitizeLogText(error_.c_str())) + "\"}";
}

namespace {
const char *MapCoreErrorCode(const std::string &error)
{
    if (error.find("not_running") != std::string::npos) return "not_running";
    if (error.find("invalid_argument") != std::string::npos) return "invalid_argument";
    if (error.find("group_not_found") != std::string::npos) return "group_not_found";
    if (error.find("group_not_selectable") != std::string::npos) return "group_not_selectable";
    if (error.find("node_not_found") != std::string::npos) return "node_not_found";
    if (error.find("group_too_large") != std::string::npos) return "group_too_large";
    if (error.find("output_too_large") != std::string::npos) return "output_too_large";
    if (error.find("probe_busy") != std::string::npos) return "probe_busy";
    if (error.find("mode_unavailable") != std::string::npos) return "mode_unavailable";
    if (error.find("mode_not_found") != std::string::npos) return "mode_not_found";
    if (error.find("cancelled") != std::string::npos) return "cancelled";
    if (error == "invalid_cursor") return "invalid_cursor";
    if (error == "connection_not_found") return "connection_not_found";
    if (error == "unsupported") return "unsupported";
    return "core_error";
}
} // namespace

SessionOwner::JsonResult SessionOwner::ListGroups(int32_t offset, int32_t limit)
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", ""};
    }
    std::string out, error;
    if (!PpCoreListGroups(offset, limit, out, error)) {
        return {false, MapCoreErrorCode(error), ""};
    }
    return {true, "", std::move(out)};
}
SessionOwner::JsonResult SessionOwner::Connections(const std::string &requestJson)
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", ""};
    }
    std::string out, error;
    if (!PpCoreConnections(requestJson, out, error)) {
        return {false, MapCoreErrorCode(error), ""};
    }
    return {true, "", std::move(out)};
}

SessionOwner::Result SessionOwner::SelectNode(const std::string &groupId, const std::string &nodeId)
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", "session is not running"};
    }
    std::string error;
    if (!PpCoreSelectNode(groupId, nodeId, error)) {
        const char *code = MapCoreErrorCode(error);
        return {false, code, code};
    }
    return {true, "", ""};
}

SessionOwner::JsonResult SessionOwner::Probe(const std::string &requestJson)
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", ""};
        if (probing_) return {false, "probe_busy", ""};
        probing_ = true;
    }
    struct ProbeReset {
        std::mutex &mu;
        bool &flag;
        ~ProbeReset()
        {
            std::lock_guard<std::mutex> lock(mu);
            flag = false;
        }
    } reset{mutex_, probing_};

    std::string out, error;
    if (!PpCoreProbe(requestJson, out, error)) {
        return {false, MapCoreErrorCode(error), ""};
    }
    return {true, "", std::move(out)};
}

SessionOwner::Result SessionOwner::CheckConfig(const std::string &config, const std::string &workDir)
{
    std::string error;
    if (!PpCoreCheckConfig(config, workDir, error)) {
        std::string sanitized = SanitizeLogText(error.c_str());
        if (sanitized.size() > 256) sanitized.resize(256);
        return {false, "invalid_config", sanitized};
    }
    return {true, "", ""};
}

SessionOwner::JsonResult SessionOwner::GetMode()
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", ""};
    }
    std::string out, error;
    if (!PpCoreGetMode(out, error)) {
        return {false, MapCoreErrorCode(error), ""};
    }
    return {true, "", std::move(out)};
}

SessionOwner::Result SessionOwner::SetMode(const std::string &mode)
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", "session is not running"};
    }
    std::string error;
    if (!PpCoreSetMode(mode, error)) {
        const char *code = MapCoreErrorCode(error);
        return {false, code, code};
    }
    return {true, "", ""};
}

SessionOwner::Result SessionOwner::ResetNetwork()
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", "session is not running"};
    }
    std::string error;
    if (!PpCoreResetNetwork(error)) {
        const char *code = MapCoreErrorCode(error);
        return {false, code, code};
    }
    return {true, "", ""};
}

SessionOwner::Result SessionOwner::SetLocalDns(const std::string &serversJson)
{
    std::string error;
    if (!PpCoreSetLocalDns(serversJson, error)) {
        std::string sanitized = SanitizeLogText(error.c_str());
        if (sanitized.size() > 256) sanitized.resize(256);
        return {false, "invalid_argument", sanitized};
    }
    return {true, "", ""};
}

SessionOwner::Result SessionOwner::Pause()
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", "session is not running"};
    }
    std::string error;
    if (!PpCorePause(error)) {
        const char *code = MapCoreErrorCode(error);
        return {false, code, code};
    }
    return {true, "", ""};
}

SessionOwner::Result SessionOwner::Wake()
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (phase_ != Phase::Running || cancelled_) return {false, "not_running", "session is not running"};
    }
    std::string error;
    if (!PpCoreWake(error)) {
        const char *code = MapCoreErrorCode(error);
        return {false, code, code};
    }
    return {true, "", ""};
}
} // namespace proxypane
