#include "../session/protection_queue.h"
#include <cassert>
#include <fcntl.h>
#include <future>
#include <iostream>
#include <sys/stat.h>
#include <unistd.h>

using proxypane::ProtectionQueue;
using namespace std::chrono_literals;
struct Pipe {
    int fds[2];
    Pipe() { assert(pipe(fds) == 0); }
    ~Pipe() { if (fds[0] >= 0) close(fds[0]); close(fds[1]); }
};
bool Open(int fd) { return fcntl(fd, F_GETFD) >= 0; }
int main()
{
    {
        Pipe pipe;
        ProtectionQueue q;
        std::promise<uint32_t> queued;
        auto worker = std::async(std::launch::async, [&] {
            return q.Protect(pipe.fds[0], [&](uint32_t id) { queued.set_value(id); return true; });
        });
        const auto id = queued.get_future().get();
        const int duplicate = q.Deliver(id);
        assert(duplicate >= 0 && duplicate != pipe.fds[0]);
        assert(fcntl(duplicate, F_GETFD) & FD_CLOEXEC);
        assert(q.Deliver(id) == -1); // a JS callback cannot start platform protect twice
        assert(!q.Drained() && worker.wait_for(5ms) == std::future_status::timeout);
        assert(q.HeldDuplicates() == 1 && !q.WaitDrained(20ms));
        assert(q.Settle(id, 0));
        assert(worker.get() == 0 && !Open(duplicate) && Open(pipe.fds[0]));
        assert(q.Drained() && !q.Settle(id, 0));
        assert(q.HeldDuplicates() == 0 && q.WaitDrained(0ms));
    }
    {
        Pipe pipe;
        ProtectionQueue q(1s);
        std::promise<uint32_t> queued;
        auto worker = std::async(std::launch::async, [&] {
            return q.Protect(pipe.fds[0], [&](uint32_t id) { queued.set_value(id); return true; });
        });
        const auto id = queued.get_future().get();
        const int duplicate = q.Deliver(id);
        assert(duplicate >= 0);
        assert(worker.get() == ProtectionQueue::kTimedOut);
        assert(Open(duplicate) && !q.Drained() && q.HeldDuplicates() == 1);
        struct stat original{}, retained{};
        assert(fstat(duplicate, &original) == 0);
        const int old = pipe.fds[0]; close(old); pipe.fds[0] = -1;
        const int replacement = open("/dev/null", O_RDONLY);
        assert(replacement >= 0);
        assert(fstat(duplicate, &retained) == 0 && original.st_ino == retained.st_ino &&
               original.st_dev == retained.st_dev);
        // Late success releases only the duplicate; it cannot revive an expired dial.
        assert(!q.Settle(id, 0) && !Open(duplicate) && Open(replacement));
        close(replacement); assert(q.Drained());
    }
    for (bool delivered : {false, true}) {
        Pipe pipe;
        ProtectionQueue q;
        std::promise<uint32_t> queued;
        auto worker = std::async(std::launch::async, [&] {
            return q.Protect(pipe.fds[0], [&](uint32_t id) { queued.set_value(id); return true; });
        });
        const auto id = queued.get_future().get();
        const int duplicate = delivered ? q.Deliver(id) : -1;
        q.Close(); q.Close();
        assert(worker.get() == ProtectionQueue::kClosed);
        assert(q.Deliver(id) == -1);
        assert(q.Protect(pipe.fds[0], [](uint32_t) { assert(false); return true; }) == ProtectionQueue::kClosed);
        if (delivered) {
            assert(Open(duplicate) && !q.Drained());
            assert(!q.Settle(id, 0) && !Open(duplicate));
        }
        assert(q.Drained());
    }
    {
        Pipe pipe;
        ProtectionQueue q;
        assert(q.Protect(-1, [](uint32_t) { assert(false); return true; }) == ProtectionQueue::kDuplicateFailed);
        assert(q.Protect(pipe.fds[0], [](uint32_t) { return false; }) == ProtectionQueue::kDispatchFailed);
        assert(q.Protect(pipe.fds[0], [](uint32_t) -> bool { throw 1; }) == ProtectionQueue::kDispatchFailed);
        assert(q.Drained());
        uint32_t first = 0;
        assert(q.Protect(pipe.fds[0], [&](uint32_t id) {
            first = id; assert(!q.Settle(id, 0)); // no platform call has started
            assert(q.Deliver(id) >= 0); assert(q.Settle(id, 7)); return true;
        }) == 7);
        assert(q.Protect(pipe.fds[0], [&](uint32_t id) {
            assert(id != first && !q.Settle(first, 0));
            assert(q.Deliver(id) >= 0); assert(q.Settle(id, 0)); q.Close(); return true;
        }) == ProtectionQueue::kClosed); // close wins over an unconsumed successful result
        assert(q.Drained());
    }
    {
        Pipe pipe;
        ProtectionQueue q(10ms, 1);
        uint32_t first = 0;
        int duplicate = -1;
        assert(q.Protect(pipe.fds[0], [&](uint32_t id) { first = id; duplicate = q.Deliver(id); return true; }) ==
               ProtectionQueue::kTimedOut);
        assert(q.Protect(pipe.fds[0], [](uint32_t) { assert(false); return true; }) == ProtectionQueue::kCapacity);
        assert(!q.Settle(first, 0) && !Open(duplicate));
        uint32_t expired = 0;
        assert(q.Protect(pipe.fds[0], [&](uint32_t id) { expired = id; return true; }) == ProtectionQueue::kTimedOut);
        assert(q.Deliver(expired) == -1 && q.Drained());
    }
    {
        // A returning worker wakes drain waiters; the wait does not run to its bound.
        Pipe pipe;
        ProtectionQueue q(50ms);
        std::promise<void> queued;
        auto worker = std::async(std::launch::async, [&] {
            return q.Protect(pipe.fds[0], [&](uint32_t) { queued.set_value(); return true; });
        });
        queued.get_future().wait();
        const auto begin = std::chrono::steady_clock::now();
        assert(!q.Drained() && q.WaitDrained(5s) && std::chrono::steady_clock::now() - begin < 2s);
        assert(worker.get() == ProtectionQueue::kTimedOut && q.HeldDuplicates() == 0);
    }
    std::cout << "PASS: protection duplicate lifetime, deadlines, cancellation, dispatch failure and capacity\n";
}
