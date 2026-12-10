// Exercise the installed C callback with one failing map allocation after dup().
#include "session/session_owner.h"
#include <cassert>
#include <cstdlib>
#include <fcntl.h>
#include <iostream>
#include <new>
#include <unistd.h>

extern "C" int32_t FakeBoxProtect(int32_t fd);
static thread_local bool failNextAllocation = false;

// Override allocation only in this standalone host executable.
void *operator new(std::size_t size)
{
    if (failNextAllocation) {
        failNextAllocation = false;
        throw std::bad_alloc();
    }
    if (auto *p = std::malloc(size == 0 ? 1 : size)) return p;
    throw std::bad_alloc();
}
void operator delete(void *p) noexcept { std::free(p); }
void operator delete(void *p, std::size_t) noexcept { std::free(p); }

struct UnusedDispatcher : proxypane::Dispatcher {
    bool Dispatch(uint32_t) override { std::abort(); }
    void Close() override {}
    void Release() override {}
};

int main()
{
    auto &owner = proxypane::SessionOwner::Process();
    assert(owner.Claim().ok);
    owner.Attach(std::make_shared<UnusedDispatcher>(), nullptr);
    int fds[2];
    assert(pipe(fds) == 0);
    assert(owner.RunStart(fds[0], "{}", "/test", nullptr).ok);

    // No competing opens on this thread/process: a closed duplicate's number can be reused.
    const int available = fcntl(fds[0], F_DUPFD_CLOEXEC, 3);
    assert(available >= 0 && close(available) == 0);
    failNextAllocation = true;
    try {
        assert(FakeBoxProtect(fds[0]) == proxypane::ProtectionQueue::kCapacity);
    } catch (...) {
        std::cerr << "FAIL: allocation failure escaped the protect callback\n";
        return 1;
    }
    assert(!failNextAllocation && fcntl(fds[0], F_GETFD) >= 0);
    const int reused = fcntl(fds[0], F_DUPFD_CLOEXEC, 3);
    assert(reused == available);
    close(reused);
    close(fds[0]);
    close(fds[1]);
    assert(owner.Snapshot().find("\"protectFailures\":1") != std::string::npos);
    assert(owner.Stop().ok);
    std::cout << "PASS: protect allocation failure returns an error and releases only the duplicate\n";
}
