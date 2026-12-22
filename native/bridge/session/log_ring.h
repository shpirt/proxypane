#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>
#include <vector>

namespace proxypane {

// Bounded, thread-safe in-memory ring buffer for unredacted core logs (ADR 0007 item 4).
// Clients pull pages by monotonic sequence cursor rather than receiving push streams.
class LogRing {
public:
    static constexpr size_t kCapacity = 4096;
    static constexpr size_t kTextBudget = 1024 * 1024;
    static constexpr size_t kMaxLogBytes = 1024;
    static constexpr size_t kMaxPullLimit = 64;
    static_assert(kCapacity > 0 && kTextBudget >= kMaxLogBytes, "log ring must fit one maximum-sized entry");

    struct Entry {
        uint64_t seq = 0;
        int64_t tsMs = 0;
        std::string level;
        std::string text;
    };

    struct PullResult {
        uint64_t nextSeq = 0;
        uint64_t latestSeq = 0;
        uint64_t dropped = 0;
        std::vector<Entry> entries;
    };

    uint64_t Append(int32_t level, const char *message, int64_t tsMs = -1);
    PullResult Pull(uint64_t afterSeq, size_t limit) const;
    std::string PullJson(uint64_t afterSeq, size_t limit) const;

private:
    mutable std::mutex mutex_;
    std::deque<Entry> entries_;
    size_t textBytes_ = 0;
    uint64_t nextSeq_ = 1;
};

} // namespace proxypane
