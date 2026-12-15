#include "log_ring.h"
#include "core_adapter.h"

#include <cassert>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

using proxypane::LogRing;
using proxypane::SanitizeSessionError;

int main()
{
    // Control char replacement and nullptr safety.
    assert(SanitizeSessionError(nullptr).empty());
    assert(SanitizeSessionError("a\nb\rc\td\x7f" "e") == "a b c d e");

    // URL userinfo and query redaction.
    const std::string urlOut = SanitizeSessionError("connect https://alice:s3cr3t@example.com:443/sub?token=xyz&foo=1");
    assert(urlOut.find("alice") == std::string::npos);
    assert(urlOut.find("s3cr3t") == std::string::npos);
    assert(urlOut.find("xyz") == std::string::npos);
    assert(urlOut.find("https://***@example.com:443/...") != std::string::npos);

    // Case-insensitive secret key/value redaction (including quoted and unquoted).
    const std::string kvOut = SanitizeSessionError("dial Password=my_pass Token: \"tok_val\" uuid=1234-5678 keyboard=ok");
    assert(kvOut.find("my_pass") == std::string::npos);
    assert(kvOut.find("tok_val") == std::string::npos);
    assert(kvOut.find("1234-5678") == std::string::npos);
    assert(kvOut.find("Password=***") != std::string::npos);
    assert(kvOut.find("Token: \"***\"") != std::string::npos);
    assert(kvOut.find("uuid=***") != std::string::npos);
    assert(kvOut.find("keyboard=ok") != std::string::npos);

    assert(SanitizeSessionError("apiKey=placeholder").find("placeholder") == std::string::npos);
    assert(SanitizeSessionError("{\"APIKEY\":\"placeholder\"}").find("placeholder") == std::string::npos);
    assert(SanitizeSessionError("monkey=visible apikeyboard=visible") == "monkey=visible apikeyboard=visible");

    // JSON-quoted keys and Authorization Bearer/Basic headers.
    const std::string jsonSecret = SanitizeSessionError("{\"password\":\"json_secret\",\"uuid\":\"u-1234\"}");
    assert(jsonSecret.find("json_secret") == std::string::npos);
    assert(jsonSecret.find("u-1234") == std::string::npos);
    assert(jsonSecret.find("\"password\":\"***\"") != std::string::npos);
    const std::string bearerOut = SanitizeSessionError("Authorization: Bearer top_secret_jwt");
    assert(bearerOut.find("top_secret_jwt") == std::string::npos);
    assert(bearerOut.find("Authorization: Bearer ***") != std::string::npos);

    // R1: Multi-field Digest Authorization headers, quoted params with spaces/semicolons, and container bounds.
    assert(SanitizeSessionError("password=before&remains safe=ok") == "password=*** safe=ok");
    assert(SanitizeSessionError("token=before'quoted'remains safe=ok") == "token=*** safe=ok");
    const std::string nested = SanitizeSessionError(R"({\"password\":\"before\\\" remains\",\"safe\":\"ok\"})");
    assert(nested.find("remains") == std::string::npos);
    assert(nested.find("safe") != std::string::npos);
    const std::string auth = SanitizeSessionError("auth: Digest username=sample, nonce=placeholder; safe=ok");
    assert(auth.find("placeholder") == std::string::npos);
    assert(auth.find("safe=ok") != std::string::npos);
    const std::string digestOut = SanitizeSessionError(
        "Authorization: Digest username=alice, nonce=SUPERSECRET, response=SECRETRESPONSE");
    assert(digestOut.find("alice") == std::string::npos);
    assert(digestOut.find("SUPERSECRET") == std::string::npos);
    assert(digestOut.find("SECRETRESPONSE") == std::string::npos);
    assert(digestOut == "Authorization: Digest ***");
    const std::string digestQuoted = SanitizeSessionError(
        "Proxy-Authorization: Digest username=\"a;b\", realm=\"my realm\", nonce=\"N1\", response=\"R1\"; ok");
    assert(digestQuoted.find("a;b") == std::string::npos);
    assert(digestQuoted.find("my realm") == std::string::npos);
    assert(digestQuoted.find("N1") == std::string::npos);
    assert(digestQuoted.find("R1") == std::string::npos);
    assert(digestQuoted == "Proxy-Authorization: Digest ***; ok");
    const std::string digestBracketed = SanitizeSessionError(
        "[Authorization: Digest username=alice, response=SECRET] ok");
    assert(digestBracketed.find("SECRET") == std::string::npos);
    assert(digestBracketed == "[Authorization: Digest ***] ok");

    // URL with '@' inside password, underscore-prefixed keys, and Go-escaped JSON quotes.
    const std::string atPass = SanitizeSessionError("https://user:p@ss@host.example/path");
    assert(atPass.find("p@ss") == std::string::npos);
    assert(atPass == "https://***@host.example/...");

    // URL path credentials, #fragment, and proxy share URI redaction.
    const std::string pathCreds = SanitizeSessionError("fetch https://sub.example:8443/api/v1/secret-token#MyNode ok");
    assert(pathCreds.find("secret-token") == std::string::npos);
    assert(pathCreds.find("MyNode") == std::string::npos);
    assert(pathCreds == "fetch https://sub.example:8443/... ok");
    const std::string fragOnly = SanitizeSessionError("https://sub.example#secret-fragment");
    assert(fragOnly.find("secret-fragment") == std::string::npos);
    assert(fragOnly == "https://sub.example#...");
    for (const char *uri : {
             "vmess://eyJhZGQiOiIxLjIuMy40In0=#NodeA",
             "vless://uuid-1234@1.2.3.4:443?security=tls#NodeB",
             "ss://YWVzLTI1Ni1nY206cGFzcw==@1.2.3.4:8388#NodeC",
             "trojan://pass123@1.2.3.4:443?sni=a.com#NodeD",
             "hysteria2://auth@1.2.3.4:443/?obfs=salamander#NodeE",
         }) {
        const std::string redactedUri = SanitizeSessionError((std::string("import ") + uri + " done").c_str());
        assert(redactedUri.find("1.2.3.4") == std::string::npos);
        assert(redactedUri.find("Node") == std::string::npos);
        assert(redactedUri.find("://*** done") != std::string::npos);
    }
    const std::string underKeys = SanitizeSessionError("pre_shared_key=psk_123 access_token=tok_456");
    assert(underKeys.find("psk_123") == std::string::npos);
    assert(underKeys.find("tok_456") == std::string::npos);
    const std::string escJson = SanitizeSessionError("\\\"password\\\":\\\"esc_secret\\\"");
    assert(escJson.find("esc_secret") == std::string::npos);

    // UTF-8 safe truncation: strictly <= 512 bytes including "...".
    std::string utf8Input(508, 'a');
    utf8Input += "\xe4\xb8\xad";
    utf8Input += "tail";
    const std::string truncated = SanitizeSessionError(utf8Input.c_str());
    assert(truncated.size() <= 512);
    assert(truncated.size() == 508 + 3); // Cut before the 3-byte char + "..."
    assert(truncated.substr(508) == "...");

    // Preserve kernel payloads, but keep the single-line and UTF-8 bounds.
    LogRing raw;
    raw.Append(kPpLogInfo, "\x1b[31mpassword=placeholder\x1b[0m\nhttps://[2001:db8::1]/sub/placeholder", 1);
    raw.Append(kPpLogInfo, utf8Input.c_str(), 2);
    const auto logs = raw.Pull(0, 2);
    assert(logs.entries.at(0).text == "password=placeholder https://[2001:db8::1]/sub/placeholder");
    assert(logs.entries.at(1).text == truncated);

    // Empty ring pull.
    LogRing ring;
    {
        const auto empty = ring.Pull(0, 10);
        assert(empty.nextSeq == 0);
        assert(empty.dropped == 0);
        assert(empty.entries.empty());
    }

    // Wrap-around and dropped count.
    for (int i = 1; i <= 300; ++i) {
        const uint64_t seq = ring.Append(i % 3 == 0 ? kPpLogError : i % 3 == 1 ? kPpLogWarn : kPpLogInfo,
                                         ("msg " + std::to_string(i)).c_str(), 1000 + i);
        assert(seq == static_cast<uint64_t>(i));
    }
    // Oldest in ring is 300 - 256 + 1 = 45. Pulling afterSeq=10 drops 11..44 -> 34 entries.
    {
        const auto page1 = ring.Pull(10, 100); // clamped to 64
        assert(page1.dropped == 34);
        assert(page1.entries.size() == LogRing::kMaxPullLimit);
        assert(page1.entries.front().seq == 45);
        assert(page1.entries.back().seq == 108);
        assert(page1.nextSeq == 108);

        const auto page2 = ring.Pull(page1.nextSeq, 0); // clamped to 1
        assert(page2.dropped == 0);
        assert(page2.entries.size() == 1);
        assert(page2.entries.front().seq == 109);

        // Future cursor.
        const auto future = ring.Pull(999, 10);
        assert(future.dropped == 0);
        assert(future.entries.empty());
        assert(future.nextSeq == 300);
    }

    // JSON escaping.
    ring.Append(kPpLogError, "quote \" slash \\", 2000);
    const std::string json = ring.PullJson(300, 10);
    assert(json.find("\"seq\":301") != std::string::npos);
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

    // ANSI CSI escape sequence stripping (real sing-box colored output + secrets + truncated ESC).
    assert(SanitizeSessionError("\x1b[36mINFO\x1b[0m[0000] [\x1b[38;5;37m123\x1b[0m 0ms] sing-box started") ==
           "INFO[0000] [123 0ms] sing-box started");
    assert(SanitizeSessionError("password=\x1b[31mtopsecret\x1b[0m ok") == "password=*** ok");
    {
        const std::string ansiKey = SanitizeSessionError("\x1b[31mpassword\x1b[0m=ansi_secret");
        assert(ansiKey.find("ansi_secret") == std::string::npos);
        assert(ansiKey == "password=***");
        const std::string truncEsc = SanitizeSessionError("prefix\x1b[38;5");
        assert(truncEsc.find('\x1b') == std::string::npos);
        assert(truncEsc == "prefix");
        assert(SanitizeSessionError("\x1b") == " ");
    }

    std::cout << "PASS: log_ring_test\n";
    return 0;
}
