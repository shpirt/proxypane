#include "protection_queue.h"
#include <fcntl.h>
#include <limits>
#include <new>
#include <stdexcept>
#include <unistd.h>

namespace proxypane {
ProtectionQueue::ProtectionQueue(std::chrono::milliseconds timeout, size_t capacity)
    : timeout_(timeout), capacity_(capacity)
{
    if (timeout.count() <= 0 || capacity == 0) throw std::invalid_argument("invalid protection bounds");
}
void ProtectionQueue::CloseDuplicate(Request &request)
{
    if (request.duplicate >= 0) {
        // Never retry close: an interrupted close may already have released the fd.
        close(request.duplicate);
        request.duplicate = -1;
    }
}
void ProtectionQueue::EraseFinished(uint32_t id)
{
    auto it = requests_.find(id);
    if (it != requests_.end() && it->second.workerDone && it->second.duplicate < 0) requests_.erase(it);
}
int32_t ProtectionQueue::Protect(int fd, const Dispatch &dispatch)
{
    uint32_t id;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (closed_ || suspended_) return kClosed;
        if (requests_.size() >= capacity_ || nextId_ == std::numeric_limits<uint32_t>::max()) return kCapacity;
        if (fd < 0) return kDuplicateFailed;
        const int duplicate = fcntl(fd, F_DUPFD_CLOEXEC, 3);
        if (duplicate < 0) return kDuplicateFailed;
        id = ++nextId_;
        try {
            requests_.emplace(id, Request{duplicate});
        } catch (const std::bad_alloc &) {
            close(duplicate);
            return kCapacity;
        } catch (...) {
            close(duplicate);
            throw;
        }
    }
    bool dispatched = false;
    try { dispatched = dispatch(id); } catch (...) { dispatched = false; }
    std::unique_lock<std::mutex> lock(mutex_);
    // The worker retains its request until the final statement below.
    Request &request = requests_.at(id);
    if (!dispatched && !request.settled) {
        request.settled = true;
        request.result = kDispatchFailed;
    }
    if (!changed_.wait_for(lock, timeout_, [&] { return request.settled; })) {
        request.settled = true;
        request.result = kTimedOut;
    }
    const int32_t result = (closed_ || suspended_) ? kClosed : request.result;
    request.workerDone = true;
    if (!request.delivered) CloseDuplicate(request);
    EraseFinished(id);
    changed_.notify_all();
    return result;
}
int ProtectionQueue::Deliver(uint32_t id)
{
    std::lock_guard<std::mutex> lock(mutex_);
    auto it = requests_.find(id);
    if (it == requests_.end() || closed_ || suspended_ || it->second.settled || it->second.delivered) return -1;
    it->second.delivered = true;
    return it->second.duplicate;
}
bool ProtectionQueue::Settle(uint32_t id, int32_t result)
{
    std::lock_guard<std::mutex> lock(mutex_);
    auto it = requests_.find(id);
    if (it == requests_.end() || !it->second.delivered || it->second.duplicate < 0) return false;
    Request &request = it->second;
    CloseDuplicate(request);
    const bool accepted = !request.settled && !closed_ && !suspended_;
    if (accepted) {
        request.result = result;
        request.settled = true;
    }
    EraseFinished(id);
    changed_.notify_all();
    return accepted;
}
void ProtectionQueue::Close()
{
    std::lock_guard<std::mutex> lock(mutex_);
    closed_ = true;
    for (auto it = requests_.begin(); it != requests_.end();) {
        Request &request = it->second;
        if (!request.settled) { request.result = kClosed; request.settled = true; }
        if (!request.delivered) CloseDuplicate(request);
        if (request.workerDone && request.duplicate < 0) it = requests_.erase(it); else ++it;
    }
    changed_.notify_all();
}
void ProtectionQueue::Suspend()
{
    std::lock_guard<std::mutex> lock(mutex_);
    suspended_ = true;
    for (auto it = requests_.begin(); it != requests_.end();) {
        Request &request = it->second;
        if (!request.settled) { request.result = kClosed; request.settled = true; }
        if (!request.delivered) CloseDuplicate(request);
        if (request.workerDone && request.duplicate < 0) it = requests_.erase(it); else ++it;
    }
    changed_.notify_all();
}
void ProtectionQueue::Resume()
{
    std::lock_guard<std::mutex> lock(mutex_);
    if (!closed_) {
        suspended_ = false;
    }
}
bool ProtectionQueue::Drained() const { return Pending() == 0; }
bool ProtectionQueue::WaitDrained(std::chrono::milliseconds bound) const
{
    std::unique_lock<std::mutex> lock(mutex_);
    return changed_.wait_for(lock, bound, [&] { return requests_.empty(); });
}
size_t ProtectionQueue::HeldDuplicates() const
{
    std::lock_guard<std::mutex> lock(mutex_);
    size_t held = 0;
    for (const auto &entry : requests_) held += entry.second.delivered && entry.second.duplicate >= 0;
    return held;
}
size_t ProtectionQueue::Pending() const
{
    std::lock_guard<std::mutex> lock(mutex_);
    return requests_.size();
}
} // namespace proxypane
