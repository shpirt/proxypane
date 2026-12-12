#include "log_ring.h"
#include "core_adapter.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstring>
#include <sstream>

namespace proxypane {
namespace {

constexpr size_t kMaxLogBytes = 512;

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

bool IsWordChar(unsigned char c)
{
    return std::isalnum(c) != 0 || c == '_';
}

char LowerAscii(unsigned char c)
{
    return static_cast<char>(std::tolower(c));
}

bool StartsWithCaseInsensitive(const std::string &text, size_t pos, const char *keyword)
{
    const size_t len = std::strlen(keyword);
    if (pos + len > text.size()) return false;
    for (size_t i = 0; i < len; ++i) {
        if (LowerAscii(static_cast<unsigned char>(text[pos + i])) != keyword[i]) return false;
    }
    return true;
}

bool IsSchemeChar(unsigned char c)
{
    return std::isalnum(c) != 0 || c == '+' || c == '-' || c == '.';
}

bool IsUrlTerminator(char c)
{
    return c == ' ' || c == '"' || c == '\'' || c == '>' || c == ')' || c == ']' || c == '}';
}

bool IsShareUriScheme(const std::string &schemeLower)
{
    static const char *const kShareSchemes[] = {
        "vmess", "vless", "trojan", "ss", "ssr", "hysteria", "hysteria2", "hy2",
        "tuic", "wireguard", "wg", "anytls", "naive", "socks", "socks4", "socks5",
    };
    for (const char *s : kShareSchemes) {
        if (schemeLower == s) return true;
    }
    return false;
}

std::string RedactUrls(const std::string &input)
{
    std::string out;
    out.reserve(input.size());
    size_t i = 0;
    while (i < input.size()) {
        if (i + 2 < input.size() && input[i] == ':' && input[i + 1] == '/' && input[i + 2] == '/') {
            size_t schemeStart = i;
            while (schemeStart > 0 && IsSchemeChar(static_cast<unsigned char>(input[schemeStart - 1]))) {
                --schemeStart;
            }
            std::string schemeLower;
            schemeLower.reserve(i - schemeStart);
            for (size_t k = schemeStart; k < i; ++k) {
                schemeLower.push_back(LowerAscii(static_cast<unsigned char>(input[k])));
            }

            out.append("://");
            i += 3;

            if (IsShareUriScheme(schemeLower)) {
                out.append("***");
                while (i < input.size() && !IsUrlTerminator(input[i])) {
                    ++i;
                }
                continue;
            }

            const size_t authorityStart = i;
            size_t atPos = std::string::npos;
            size_t scan = i;
            while (scan < input.size()) {
                const char c = input[scan];
                if (IsUrlTerminator(c) || c == '/' || c == '?' || c == '#') break;
                if (c == '@') {
                    atPos = scan;
                }
                ++scan;
            }
            if (atPos != std::string::npos && atPos > authorityStart) {
                out.append("***@");
                i = atPos + 1;
            }
            if (scan > i) {
                out.append(input, i, scan - i);
                i = scan;
            }
            if (i < input.size() && input[i] == '/') {
                const bool hasNonEmptyPath = i + 1 < input.size() &&
                    !IsUrlTerminator(input[i + 1]) && input[i + 1] != '?' && input[i + 1] != '#';
                if (hasNonEmptyPath) {
                    out.append("/...");
                    ++i;
                    while (i < input.size() && !IsUrlTerminator(input[i])) {
                        ++i;
                    }
                    continue;
                }
                out.push_back('/');
                ++i;
            }
            if (i < input.size() && input[i] == '?') {
                out.append("?...");
                ++i;
                while (i < input.size() && !IsUrlTerminator(input[i])) {
                    ++i;
                }
                continue;
            }
            if (i < input.size() && input[i] == '#') {
                out.append("#...");
                ++i;
                while (i < input.size() && !IsUrlTerminator(input[i])) {
                    ++i;
                }
                continue;
            }
            continue;
        }
        if (input[i] == '?') {
            // Check if this looks like a URL query (preceded by non-space).
            if (i > 0 && input[i - 1] != ' ') {
                out.append("?...");
                ++i;
                while (i < input.size()) {
                    const char c = input[i];
                    if (IsUrlTerminator(c) || c == '#') break;
                    ++i;
                }
                continue;
            }
        }
        out.push_back(input[i]);
        ++i;
    }
    return out;
}

std::string RedactSecrets(const std::string &input)
{
    static const char *const kKeys[] = {
        "authorization", "private_key", "password", "passwd", "secret", "token", "uuid", "auth", "apikey", "key",
    };
    std::string out;
    out.reserve(input.size());
    size_t i = 0;
    while (i < input.size()) {
        bool matched = false;
        // Allow '_' before keyword so pre_shared_key / access_token / obfs_password match.
        if (i == 0 || std::isalnum(static_cast<unsigned char>(input[i - 1])) == 0) {
            for (const char *kw : kKeys) {
                const size_t kwLen = std::strlen(kw);
                if (!StartsWithCaseInsensitive(input, i, kw)) continue;
                size_t after = i + kwLen;
                if (after < input.size() && IsWordChar(static_cast<unsigned char>(input[after]))) continue;
                if (i > 0 && (input[i - 1] == '"' || input[i - 1] == '\'')) {
                    if (after + 1 < input.size() && input[after] == '\\' && input[after + 1] == input[i - 1]) {
                        after += 2;
                    } else if (after < input.size() && input[after] == input[i - 1]) {
                        ++after;
                    }
                }
                size_t ws1 = after;
                while (ws1 < input.size() && input[ws1] == ' ') ++ws1;
                if (ws1 >= input.size() || (input[ws1] != '=' && input[ws1] != ':')) continue;
                size_t valStart = ws1 + 1;
                while (valStart < input.size() && input[valStart] == ' ') ++valStart;
                const bool escapedQuote = valStart + 1 < input.size() && input[valStart] == '\\' &&
                    (input[valStart + 1] == '"' || input[valStart + 1] == '\'');
                if (escapedQuote) {
                    const char quote = input[valStart + 1];
                    out.append(input, i, valStart - i);
                    out.push_back('\\');
                    out.push_back(quote);
                    out.append("***");
                    size_t valEnd = valStart + 2;
                    while (valEnd < input.size()) {
                        if (input[valEnd] == '\\' && valEnd + 1 < input.size() && input[valEnd + 1] == quote) {
                            out.push_back('\\');
                            out.push_back(quote);
                            valEnd += 2;
                            break;
                        }
                        if (input[valEnd] == quote) {
                            out.push_back(quote);
                            ++valEnd;
                            break;
                        }
                        ++valEnd;
                    }
                    i = valEnd;
                } else if (valStart < input.size() && (input[valStart] == '"' || input[valStart] == '\'')) {
                    out.append(input, i, valStart - i);
                    const char quote = input[valStart];
                    out.push_back(quote);
                    out.append("***");
                    size_t valEnd = valStart + 1;
                    while (valEnd < input.size()) {
                        if (input[valEnd] == '\\' && valEnd + 1 < input.size()) {
                            valEnd += 2;
                            continue;
                        }
                        if (input[valEnd] == quote) {
                            out.push_back(quote);
                            ++valEnd;
                            break;
                        }
                        ++valEnd;
                    }
                    i = valEnd;
                } else {
                    const bool isAuthHeader = std::strcmp(kw, "authorization") == 0;
                    for (const char *scheme : {"bearer ", "basic ", "digest "}) {
                        if (StartsWithCaseInsensitive(input, valStart, scheme)) {
                            valStart += std::strlen(scheme);
                            while (valStart < input.size() && input[valStart] == ' ') ++valStart;
                            break;
                        }
                    }
                    out.append(input, i, valStart - i);
                    out.append("***");
                    size_t valEnd = valStart;
                    if (isAuthHeader) {
                        char inQuote = 0;
                        while (valEnd < input.size()) {
                            const char c = input[valEnd];
                            if (inQuote != 0) {
                                if (c == '\\' && valEnd + 1 < input.size()) {
                                    valEnd += 2;
                                    continue;
                                }
                                if (c == inQuote) {
                                    inQuote = 0;
                                }
                                ++valEnd;
                                continue;
                            }
                            if (c == '"' || c == '\'') {
                                inQuote = c;
                                ++valEnd;
                                continue;
                            }
                            if (c == ';' || c == '}' || c == ']' || c == ')') {
                                break;
                            }
                            ++valEnd;
                        }
                    } else {
                        while (valEnd < input.size()) {
                            const char c = input[valEnd];
                            if (c == ' ' || c == ',' || c == ';' || c == '&' || c == '"' || c == '\'' ||
                                c == ')' || c == ']' || c == '}') {
                                break;
                            }
                            ++valEnd;
                        }
                    }
                    i = valEnd;
                }
                matched = true;
                break;
            }
        }
        if (!matched) {
            out.push_back(input[i]);
            ++i;
        }
    }
    return out;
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
    return text.substr(0, cut) + "...";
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

} // namespace

std::string SanitizeLogText(const char *raw)
{
    if (raw == nullptr) return "";
    std::string cleaned;
    cleaned.reserve(std::strlen(raw));
    for (const unsigned char *p = reinterpret_cast<const unsigned char *>(raw); *p != 0;) {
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
    const std::string redacted = RedactSecrets(RedactUrls(cleaned));
    return TruncateUtf8(redacted, kMaxLogBytes);
}

uint64_t LogRing::Append(int32_t level, const char *message, int64_t tsMs)
{
    Entry entry;
    entry.tsMs = tsMs < 0 ? NowMs() : tsMs;
    entry.level = LevelName(level);
    entry.text = SanitizeLogText(message);
    std::lock_guard<std::mutex> lock(mutex_);
    entry.seq = nextSeq_++;
    if (entries_.size() >= kCapacity) {
        entries_.pop_front();
    }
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
    const uint64_t oldestSeq = entries_.front().seq;
    if (afterSeq >= latestSeq) {
        result.nextSeq = latestSeq;
        return result;
    }
    if (oldestSeq > afterSeq + 1) {
        result.dropped = oldestSeq - 1 - afterSeq;
    }
    for (const auto &entry : entries_) {
        if (entry.seq <= afterSeq) continue;
        result.entries.push_back(entry);
        if (result.entries.size() >= boundedLimit) break;
    }
    result.nextSeq = result.entries.empty() ? latestSeq : result.entries.back().seq;
    return result;
}

std::string LogRing::PullJson(uint64_t afterSeq, size_t limit) const
{
    const PullResult pulled = Pull(afterSeq, limit);
    std::ostringstream out;
    out << "{\"version\":1,\"nextSeq\":" << pulled.nextSeq << ",\"dropped\":" << pulled.dropped << ",\"entries\":[";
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
