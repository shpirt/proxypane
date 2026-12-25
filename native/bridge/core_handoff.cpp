#include "core_handoff.h"
#include "core_adapter.h"

#include <cerrno>
#include <chrono>
#include <climits>
#include <fcntl.h>
#include <sstream>
#include <string>
#include <sys/file.h>
#include <unistd.h>

namespace {
// The stable transaction inode serializes admission and journal replacement.
// UI and VPN leases belong to processes, never to Ability instances. Only
// successful boot/admit can retain a lock after the transaction guard closes.
struct File {
    int fd;
    explicit File(const std::string &path, int flags) : fd(open(path.c_str(), flags | O_CLOEXEC | O_NOFOLLOW, 0600)) {}
    ~File() { if (fd >= 0) close(fd); }
    File(const File &) = delete;
    File &operator=(const File &) = delete;
    // Intentionally leave this close-on-exec fd open until process exit.
    void KeepUntilExit() { fd = -1; }
    bool Lock() const
    {
        if (fd < 0) return false;
        int result;
        do {
            result = flock(fd, LOCK_EX | LOCK_NB);
        } while (result < 0 && errno == EINTR);
        return result == 0;
    }
};

bool Token(const std::string &s)
{
    if (s.size() != 36) return false;
    for (size_t i = 0; i < s.size(); ++i) {
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (s[i] != '-') return false;
        } else if (!(s[i] >= '0' && s[i] <= '9') && !(s[i] >= 'a' && s[i] <= 'f')) return false;
    }
    return true;
}

struct Journal {
    std::string phase = "idle";
    std::string ui = "-";
    std::string operation = "-";
    int owner = 0;
    int vpn = 0;
    long long last = 0;

    std::string Encode() const
    {
        std::ostringstream out;
        out << "1 " << PpCoreId() << ' ' << phase << ' ' << ui << ' ' << operation << ' '
            << owner << ' ' << vpn << ' ' << last << '\n';
        return out.str();
    }

    bool Read(const std::string &path)
    {
        File file(path, O_RDONLY);
        if (file.fd < 0) return errno == ENOENT;
        char data[256];
        ssize_t n = read(file.fd, data, sizeof(data));
        if (n <= 0 || n == sizeof(data)) return false;
        const std::string raw(data, n);
        std::istringstream in(raw);
        std::string version, core;
        if (!(in >> version >> core >> phase >> ui >> operation >> owner >> vpn >> last) ||
            raw != Encode() || !Token(ui) || owner <= 0 || vpn < 0 || last < 0) return false;
        // In idle the only possible operation is a single outstanding launch.
        if (phase == "idle") return operation == "-" || Token(operation);
        if (!Token(operation)) return false;
        if (phase == "stopping" || phase == "released") return vpn > 0;
        return phase == "ready" || phase == "armed" || phase == "loading";
    }

    bool Save(const std::string &path) const
    {
        const std::string tmp = path + ".tmp";
        const std::string data = Encode();
        File file(tmp, O_WRONLY | O_CREAT | O_TRUNC);
        if (file.fd < 0 || write(file.fd, data.data(), data.size()) != static_cast<ssize_t>(data.size()) ||
            fsync(file.fd) != 0) return false;
        const int fd = file.fd;
        file.fd = -1;
        return close(fd) == 0 && rename(tmp.c_str(), path.c_str()) == 0;
    }
};

bool Gone(int pid)
{
    // Extra proof for restart only. Permission errors or a recycled PID
    // cannot authorize a handoff, even if the lease is already free.
    return pid > 0 && getpgid(pid) == -1 && errno == ESRCH;
}

std::string Transition(const std::string &dir, const std::string &action, const std::string &ui,
                       const std::string &op)
{
    if (dir.empty() || dir.front() != '/' || !Token(ui)) return "invalid";
    const std::string path = dir + "/core-handoff.v1";
    File guard(path + ".lock", O_RDWR | O_CREAT);
    if (!guard.Lock()) return "busy";
    Journal s;
    if (!s.Read(path)) return "invalid";
    const int pid = getpid();
    const auto saved = [&](const char *result) { return s.Save(path) ? result : "storage"; };
    if (action == "released") {
        if (s.vpn != pid || s.phase != "stopping") return "ignored";
        s.phase = "released";
        return saved("ok");
    }
    File uiLease(path + ".ui", O_RDWR | O_CREAT);
    const bool uiFree = uiLease.Lock();
    if (!uiFree && (uiLease.fd < 0 || errno != EWOULDBLOCK)) return "storage";
    const bool owner = !uiFree && s.ui == ui && s.owner == pid;
    if (action == "abort") {
        if (!owner || s.phase == "idle" || op != s.operation || !Token(op) || s.phase == "loading") return "blocked";
        s.phase = "idle";
        s.operation = "-";
        return saved("ok");
    }
    File lease(path + ".vpn", O_RDWR | O_CREAT);
    const bool free = lease.Lock();
    const bool held = !free && lease.fd >= 0 && errno == EWOULDBLOCK;
    if (action == "ready") {
        if (!owner || s.phase != "idle") return "blocked";
        if (free) return "ok";
        return held ? "waiting" : "storage";
    }
    if (action == "launch") {
        if (!free || !owner || s.phase != "idle" || !Token(op) || op == ui) return "blocked";
        // Supersede any delayed Want. A restart intent also replaces this
        // ticket, and abort must never restore it.
        s.operation = op;
        return saved("ok");
    }
    if (action == "admit") {
        // Idle admission requires the live process lease and a fresh launch ticket.
        // A remembered Extension PID can be recycled after the lease is gone.
        if (s.phase != "idle" || s.operation != ui || !free || uiFree || s.owner == pid) return "blocked";
        s.operation = "-";
        s.vpn = pid;
        if (!s.Save(path)) return "storage";
        lease.KeepUntilExit();
        return "ok";
    }
    const auto exited = [&] { return free && (s.vpn == 0 || Gone(s.vpn)); };
    if (action == "boot") {
        // Ability recreation in this process reuses its lease. Another UI
        // cannot replace a live owner's journal, even in idle.
        if (!uiFree && s.owner != pid) return "blocked";
        if (s.phase == "idle" && owner) return "ok";
        // Only an outstanding handoff requires proof of the old UI's exit.
        // In an idle journal that PID may have been recycled since the last boot.
        if (s.phase != "idle") {
            if (!uiFree || s.ui == ui || !Gone(s.owner)) return "blocked";
            // An interrupted stop has not authorized a restart. The old UI
            // may have died before sending stop. Reattach to its live VPN
            // under the unchanged selection instead of orphaning it.
            const bool resume = (s.phase == "stopping" || s.phase == "released") &&
                held && s.vpn > 0;
            if (!exited() && !resume) return "blocked";
        }
        s.owner = pid;
        s.ui = ui;
        const bool load = s.phase == "armed";
        // The only installed choice is unchanged. A dead writer before arm or
        // during load rolls back on a fresh boot, never retries a restart.
        s.phase = load ? "loading" : "idle";
        if (!load) s.operation = "-";
        if (!s.Save(path)) return "storage";
        if (uiFree) uiLease.KeepUntilExit();
        return load ? "load" : "ok";
    }
    if (!owner) return "blocked";
    if (action == "commit") {
        if (s.phase != "loading" || !exited() || std::string(PpCoreLoadState()) != "ready") return "blocked";
        s.phase = "idle";
        s.operation = "-";
        s.vpn = 0;
        return saved("ok");
    }
    if (!Token(op)) return "invalid";
    const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    if (action == "arm") {
        if (s.operation != op || (s.phase != "released" && s.phase != "ready")) return "blocked";
        if (!exited()) return "waiting";
        s.phase = "armed";
        s.last = now;
        return saved("ok");
    }
    if (s.phase != "idle" || (action != "stop" && action != "offline")) return "blocked";
    if (now >= s.last && now - s.last < 3000) return "limited";
    if (action == "stop") {
        if (!held || s.vpn <= 0) return "unknown";
        s.phase = "stopping";
    } else {
        if (!exited()) return "unknown";
        s.phase = "ready";
    }
    s.operation = op;
    s.last = now;
    return saved("ok");
}
} // namespace

napi_value CoreHandoff(napi_env env, napi_callback_info info)
{
    size_t count = 5;
    napi_value args[5]{};
    std::string input[4];
    bool valid = napi_get_cb_info(env, info, &count, args, nullptr, nullptr) == napi_ok && count == 4;
    for (size_t i = 0; valid && i < 4; ++i) {
        char buf[PATH_MAX];
        size_t n = 0;
        valid = napi_get_value_string_utf8(env, args[i], buf, sizeof(buf), &n) == napi_ok &&
            n < sizeof(buf) - 1 && std::string(buf, n).find('\0') == std::string::npos;
        if (valid) input[i].assign(buf, n);
    }
    const auto result = valid ? Transition(input[0], input[1], input[2], input[3]) : "invalid";
    napi_value value = nullptr;
    napi_create_string_utf8(env, result.c_str(), NAPI_AUTO_LENGTH, &value);
    return value;
}
