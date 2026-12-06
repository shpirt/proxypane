#pragma once
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <map>
#include <mutex>

namespace proxypane {
// Per-session protection owner. The Native session keeps this object alive until
// Drained(), joins its workers, and separately waits for its JS dispatcher to
// finalize. Drained alone does not prove TSFN/JS environment cleanup.
class ProtectionQueue {
public:
    using Dispatch = std::function<bool(uint32_t)>; // Enqueue only; must not block.
    static constexpr int32_t kClosed = -1, kDispatchFailed = -2, kTimedOut = -3,
        kDuplicateFailed = -4, kCapacity = -5;
    static constexpr size_t kDefaultCapacity = 256;
    explicit ProtectionQueue(std::chrono::milliseconds timeout = std::chrono::seconds(5),
                             size_t capacity = kDefaultCapacity);
    ProtectionQueue(const ProtectionQueue &) = delete;
    ProtectionQueue &operator=(const ProtectionQueue &) = delete;
    // Called on a core worker: borrows the original fd and waits for actual settlement.
    int32_t Protect(int fd, const Dispatch &dispatch);
    // Called immediately before invoking platform protect on the JS thread.
    // Returns the bridge-owned duplicate, or -1 when the request has expired.
    int Deliver(uint32_t id);
    // Called only after the platform operation has settled (success or failure).
    bool Settle(uint32_t id, int32_t result);
    // Reject new/queued calls, wake workers; delivered duplicates remain owned.
    void Close();
    // Temporarily reject new/queued calls and wake waiting workers during core reload;
    // delivered duplicates remain owned until Settle().
    void Suspend();
    // Allow protection requests again after Suspend(); never re-opens after Close().
    void Resume();
    bool Drained() const;
    // Blocks until Drained() or the bound passes; a request ends only when its worker returned
    // and any delivered duplicate settled.
    bool WaitDrained(std::chrono::milliseconds bound) const;
    size_t Pending() const;
    // Delivered duplicates whose platform call has not settled (diagnostics).
    size_t HeldDuplicates() const;
private:
    struct Request {
        int duplicate;
        bool delivered = false, workerDone = false, settled = false;
        int32_t result = kClosed;
    };
    static void CloseDuplicate(Request &request);
    void EraseFinished(uint32_t id);
    const std::chrono::milliseconds timeout_;
    const size_t capacity_;
    mutable std::mutex mutex_;
    mutable std::condition_variable changed_;
    std::map<uint32_t, Request> requests_;
    uint32_t nextId_ = 0;
    bool closed_ = false;
    bool suspended_ = false;
};
} // namespace proxypane
