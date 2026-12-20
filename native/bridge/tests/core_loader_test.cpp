#include "core_loader.h"
#include <atomic>
#include <cassert>
#include <thread>
#include <vector>

namespace {
struct Api { int value = 0; };
using Loader = proxypane::CoreLoader<Api>;
Loader *active = nullptr;
std::atomic<int> calls{0};
bool success;
constexpr int kWorkers = 12;
std::atomic<int> entrants{0};
std::atomic<bool> release{false};

bool Resolve(Api &candidate)
{
    ++calls;
    candidate.value = 42;
    while (!release.load()) std::this_thread::yield();
    assert(!active->Ready());
    assert(!active->Ensure()); // synchronous constructor re-entry
    return success;
}

void Run(bool ok)
{
    Loader loader(Resolve);
    active = &loader;
    success = ok;
    calls = 0;
    entrants = 0;
    release = false;
    assert(loader.Status() == Loader::State::Idle && !loader.Ready());
    std::vector<std::thread> workers;
    for (int i = 0; i < kWorkers; ++i) {
        workers.emplace_back([&loader, ok] {
            ++entrants;
            assert(loader.Ensure() == ok);
            if (ok) assert(loader.Ready()->value == 42);
            else assert(!loader.Ready());
        });
    }
    // Hold resolution open so even a fast host observes the unpublished state.
    while (entrants != kWorkers || calls == 0) std::this_thread::yield();
    assert(loader.Status() == Loader::State::Loading && !loader.Ready());
    release = true;
    for (auto &worker : workers) worker.join();
    assert(loader.Status() == (ok ? Loader::State::Ready : Loader::State::Failed));
    assert(loader.Ensure() == ok && calls == 1);
}
} // namespace

int main()
{
    Run(false);
    Run(true);
}
