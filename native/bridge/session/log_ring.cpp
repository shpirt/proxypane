#include "log_ring.h"
#include "core_adapter.h"

#include <algorithm>
#include <chrono>
#include <sstream>

namespace proxypane {
namespace {

int64_t NowMs()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}

const char *LevelName(int32_t level)
{
    switch (level) {
        case kPpLogInfo: return "info";
        case kPpLogWarn: return "warn";
        case kPpLogError: return "error";
        case kPpLogDebug: return "debug";
        case kPpLogTrace: return "trace";
        case kPpLogFatal: return "fatal";
        case kPpLogPanic: return "panic";
        default: return "unknown"; // Rejected at the control protocol boundary.
    }
}

std::string TruncateUtf8(const std::string &text, size_t maxBytes)
{
    if (text.size() <= maxBytes) return text;
    if (maxBytes <= 3) return std::string(maxBytes, '.');
    size_t cut = maxBytes - 3;
    // Back off continuation bytes (10xxxxxx) so we never split a multi-byte UTF-8 sequence.
    while (cut > 0 && (static_cast<unsigned char>(text[cut]) & 0xC0) == 0x80) {
        --cut;
    }
    std::string result;
    result.reserve(maxBytes);
    result.append(text, 0, cut);
    result.append("...");
    return result;
}

void AppendJsonEscaped(std::ostringstream &out, const std::string &text)
{
    for (unsigned char c : text) {
        switch (c) {
            case '"': out << "\\\""; break;
            case '\\': out << "\\\\"; break;
            case '\b': out << "\\b"; break;
            case '\f': out << "\\f"; break;
            case '\n': out << "\\n"; break;
            case '\r': out << "\\r"; break;
            case '\t': out << "\\t"; break;
            default:
                if (c < 0x20) {
                    out << ' ';
                } else {
                    out << static_cast<char>(c);
                }
                break;
        }
    }
}

std::string CleanLogText(const char *raw)
{
    if (raw == nullptr) return "";
    std::string cleaned;
    // One byte beyond the limit distinguishes exact fits without scanning a long tail.
    const auto *p = reinterpret_cast<const unsigned char *>(raw);
    while (*p != 0 && cleaned.size() <= LogRing::kMaxLogBytes) {
        // Strip ANSI CSI escape sequences (e.g. sing-box color codes) before control-char scrubbing.
        if (*p == 0x1b && *(p + 1) == '[') {
            p += 2;
            while (*p >= 0x30 && *p <= 0x3f) ++p; // parameter bytes
            while (*p >= 0x20 && *p <= 0x2f) ++p; // intermediate bytes
            if (*p >= 0x40 && *p <= 0x7e) ++p;    // final byte
            continue;
        }
        cleaned.push_back((*p < 0x20 || *p == 0x7f) ? ' ' : static_cast<char>(*p));
        ++p;
    }
    return cleaned;
}

} // namespace

uint64_t LogRing::Append(int32_t level, const char *message, int64_t tsMs)
{
    Entry entry;
    entry.tsMs = tsMs < 0 ? NowMs() : tsMs;
    entry.level = LevelName(level);
    entry.text = TruncateUtf8(CleanLogText(message), kMaxLogBytes);
    std::lock_guard<std::mutex> lock(mutex_);
    entry.seq = nextSeq_++;
    while (entries_.size() >= kCapacity || textBytes_ + entry.text.size() > kTextBudget) {
        textBytes_ -= entries_.front().text.size();
        entries_.pop_front();
    }
    textBytes_ += entry.text.size();
    entries_.push_back(std::move(entry));
    return entries_.back().seq;
}

LogRing::PullResult LogRing::Pull(uint64_t afterSeq, size_t limit) const
{
    const size_t boundedLimit = std::max<size_t>(1, std::min(limit, kMaxPullLimit));
    PullResult result;
    std::lock_guard<std::mutex> lock(mutex_);
    if (entries_.empty()) {
        return result;
    }
    const uint64_t latestSeq = entries_.back().seq;
    result.latestSeq = latestSeq;
    const uint64_t oldestSeq = entries_.front().seq;
    if (afterSeq >= latestSeq) {
        result.nextSeq = latestSeq;
        return result;
    }
    if (oldestSeq > afterSeq + 1) {
        result.dropped = oldestSeq - 1 - afterSeq;
    }
    // Sequence numbers are contiguous. Deep pages need not scan older entries.
    const size_t start = afterSeq < oldestSeq ? 0 : static_cast<size_t>(afterSeq - oldestSeq + 1);
    const size_t count = std::min(boundedLimit, entries_.size() - start);
    result.entries.assign(entries_.begin() + start, entries_.begin() + start + count);
    result.nextSeq = result.entries.back().seq;
    return result;
}

std::string LogRing::PullJson(uint64_t afterSeq, size_t limit) const
{
    const PullResult pulled = Pull(afterSeq, limit);
    std::ostringstream out;
    out << "{\"version\":1,\"nextSeq\":" << pulled.nextSeq << ",\"latestSeq\":" << pulled.latestSeq
        << ",\"dropped\":" << pulled.dropped << ",\"entries\":[";
    for (size_t i = 0; i < pulled.entries.size(); ++i) {
        if (i > 0) out << ',';
        const auto &e = pulled.entries[i];
        out << "{\"seq\":" << e.seq << ",\"tsMs\":" << e.tsMs << ",\"level\":\"" << e.level << "\",\"text\":\"";
        AppendJsonEscaped(out, e.text);
        out << "\"}";
    }
    out << "]}";
    return out.str();
}

} // namespace proxypane
