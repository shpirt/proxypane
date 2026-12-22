#include "log_ring.h"
#include "core_adapter.h"

#include <cassert>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

using proxypane::LogRing;

int main()
{
    // UTF-8 safe truncation: strictly <= 1024 bytes including "...".
    std::string utf8Input(1020, 'a');
    utf8Input += "\xe4\xb8\xad";
    utf8Input += "tail";
    // Preserve kernel payloads, but keep the single-line and UTF-8 bounds.
    LogRing raw;
    raw.Append(kPpLogInfo, "\x1b[31mpassword=placeholder\x1b[0m\nhttps://[2001:db8::1]/sub/placeholder", 1);
    raw.Append(kPpLogInfo, utf8Input.c_str(), 2);
    const auto logs = raw.Pull(0, 2);
    assert(logs.entries.at(0).text == "password=placeholder https://[2001:db8::1]/sub/placeholder");
    assert(logs.entries.at(1).text == std::string(1020, 'a') + "...");

    // Empty ring pull.
    LogRing ring;
    {
        const auto empty = ring.Pull(0, 10);
        assert(empty.nextSeq == 0);
        assert(empty.dropped == 0);
        assert(empty.entries.empty());
    }

    // Wrap-around and dropped count.
    constexpr uint64_t total = LogRing::kCapacity + 44;
    for (uint64_t i = 1; i <= total; ++i) {
        const uint64_t seq = ring.Append(i % 3 == 0 ? kPpLogError : i % 3 == 1 ? kPpLogWarn : kPpLogInfo,
                                         ("msg " + std::to_string(i)).c_str(), 1000 + i);
        assert(seq == static_cast<uint64_t>(i));
    }
    // Oldest in ring is total - kCapacity + 1 = 45. Pulling afterSeq=10 drops 11..44 -> 34 entries.
    {
        const auto page1 = ring.Pull(10, 100); // clamped to 64
        assert(page1.dropped == 34 && page1.latestSeq == total);
        assert(page1.entries.size() == LogRing::kMaxPullLimit);
        assert(page1.entries.front().seq == 45);
        assert(page1.entries.back().seq == 108);
        assert(page1.nextSeq == 108);

        const auto page2 = ring.Pull(page1.nextSeq, 0); // clamped to 1
        assert(page2.dropped == 0);
        assert(page2.entries.size() == 1);
        assert(page2.entries.front().seq == 109);

        // Future cursor.
        const auto future = ring.Pull(UINT64_MAX, 10);
        assert(future.dropped == 0);
        assert(future.entries.empty());
        assert(future.nextSeq == total);
    }

    // An exact fit is retained. One long line can evict multiple short entries.
    LogRing bytes;
    const std::string full(LogRing::kMaxLogBytes, 'a');
    constexpr size_t lines = LogRing::kTextBudget / LogRing::kMaxLogBytes;
    bytes.Append(kPpLogInfo, "x");
    bytes.Append(kPpLogInfo, "y");
    for (size_t i = 0; i < lines - 1; ++i) bytes.Append(kPpLogDebug, full.c_str());
    assert(bytes.Pull(0, 1).dropped == 0);
    bytes.Append(kPpLogWarn, full.c_str());
    const auto exact = bytes.Pull(0, 1);
    assert(exact.dropped == 2 && exact.entries.at(0).text == full);
    bytes.Append(kPpLogError, std::string(1024 * 1024, 'b').c_str());
    assert(bytes.Pull(1, 1).dropped == 2);
    const auto tail = bytes.Pull(lines + 1, 64);
    assert(tail.entries.size() == 2 && tail.entries.back().text == std::string(1021, 'b') + "...");
    assert(bytes.Pull(tail.nextSeq, 1).entries.empty());

    // JSON escaping.
    ring.Append(kPpLogError, "quote \" slash \\", 2000);
    const std::string json = ring.PullJson(total, 10);
    assert(json.find("\"seq\":" + std::to_string(total + 1)) != std::string::npos);
    assert(json.find("\"level\":\"error\"") != std::string::npos);
    assert(json.find("quote \\\" slash \\\\") != std::string::npos);

    // Multi-thread concurrent append + pull.
    LogRing mtRing;
    std::vector<std::thread> writers;
    for (int t = 0; t < 4; ++t) {
        writers.emplace_back([&mtRing, t]() {
            for (int i = 0; i < 100; ++i) {
                mtRing.Append(kPpLogInfo, ("t" + std::to_string(t) + "-" + std::to_string(i)).c_str(), i);
            }
        });
    }
    for (int i = 0; i < 50; ++i) {
        (void)mtRing.PullJson(0, 16);
    }
    for (auto &w : writers) w.join();
    const auto finalPull = mtRing.Pull(399, 10);
    assert(finalPull.nextSeq == 400);
    assert(finalPull.entries.size() == 1);

    raw.Append(kPpLogInfo, nullptr, 3);
    raw.Append(kPpLogInfo, "a\nb\rc\td\x7f" "e", 4);
    raw.Append(kPpLogInfo, "\x1b[36mINFO\x1b[0m \x1b[38;5;37m123\x1b[0m", 5);
    raw.Append(kPpLogInfo, "prefix\x1b[38;5", 6);
    raw.Append(kPpLogInfo, "\x1b", 7);
    const auto cleaned = raw.Pull(2, 5);
    assert(cleaned.entries.at(0).text.empty());
    assert(cleaned.entries.at(1).text == "a b c d e");
    assert(cleaned.entries.at(2).text == "INFO 123");
    assert(cleaned.entries.at(3).text == "prefix");
    assert(cleaned.entries.at(4).text == " ");

    std::cout << "PASS: log_ring_test\n";
    return 0;
}
