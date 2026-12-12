// sing-box implementation of the compile-time core seam. The library and header come from the
// pinned build in config/cores.json (pp-box-1 ABI), validated by apps/harmony/build.py.
#include "core_adapter.h"

#include <atomic>
#include <cstdint>

#include "pp_box_abi.h"

const char *PpCoreId() { return "sing-box"; }
const char *PpCoreFamilyId() { return "sing-box"; }
const char *PpCoreAbi() { return "pp-box-6"; }

bool PpCoreLinked()
{
    // A real call into the core library: the bridge then depends on it (DT_NEEDED) and the
    // package check can verify that only the selected core is linked.
    return PpBoxMetric(0) >= 0;
}

namespace {
std::atomic<PpCoreLogFn> g_log{nullptr};

// sing-box levels: panic 0, fatal 1, error 2, warn 3, info 4, debug 5, trace 6.
void ForwardLog(int32_t level, const char *message)
{
    const PpCoreLogFn log = g_log.load();
    if (!log) return;
    static constexpr int32_t levels[] = {
        kPpLogPanic, kPpLogFatal, kPpLogError, kPpLogWarn, kPpLogInfo, kPpLogDebug, kPpLogTrace
    };
    if (level < 0 || level >= static_cast<int32_t>(sizeof(levels) / sizeof(levels[0]))) {
        log(kPpLogError, "Unsupported sing-box log level");
        return;
    }
    log(levels[level], message ? message : "");
}

bool Result(int32_t code, const char *buffer, std::string &error)
{
    if (code == 0) return true;
    error = buffer[0] ? buffer : "sing-box reported failure without detail";
    return false;
}
} // namespace

void PpCoreSetCallbacks(PpCoreProtectFn protect, PpCoreLogFn log)
{
    g_log.store(log);
    PpBoxSetCallbacks(protect, ForwardLog);
}

bool PpCoreStart(int32_t tunFd, std::string config, std::string workDir, std::string &error)
{
    char buffer[512] = {0};
    // pp-box-1 takes mutable C strings; the copies live until PpBoxStart returns.
    return Result(PpBoxStart(tunFd, config.data(), workDir.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreClose(std::string &error)
{
    char buffer[512] = {0};
    // The Go owner keeps New/Start/Close failures uncertain and repeats the failure on every call.
    return Result(PpBoxClose(buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreListGroups(int32_t offset, int32_t limit, std::string &jsonOut, std::string &error)
{
    std::string out(256 * 1024, '\0');
    char buffer[512] = {0};
    const int32_t code = PpBoxListGroups(offset, limit, out.data(), static_cast<int32_t>(out.size()),
                                         buffer, sizeof(buffer));
    if (!Result(code, buffer, error)) return false;
    jsonOut.assign(out.c_str());
    return true;
}

bool PpCoreSelectNode(const std::string &groupId, const std::string &nodeId, std::string &error)
{
    std::string gid = groupId;
    std::string nid = nodeId;
    char buffer[512] = {0};
    return Result(PpBoxSelectNode(gid.data(), nid.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreProbe(const std::string &requestJson, std::string &jsonOut, std::string &error)
{
    std::string req = requestJson;
    std::string out(256 * 1024, '\0');
    char buffer[512] = {0};
    const int32_t code = PpBoxProbe(req.data(), out.data(), static_cast<int32_t>(out.size()),
                                    buffer, sizeof(buffer));
    if (!Result(code, buffer, error)) return false;
    jsonOut.assign(out.c_str());
    return true;
}
bool PpCoreConnections(const std::string &requestJson, std::string &jsonOut, std::string &error)
{
    std::string req = requestJson;
    std::string out(256 * 1024, '\0');
    char buffer[512] = {0};
    const int32_t code = PpBoxConnections(req.data(), out.data(), static_cast<int32_t>(out.size()),
                                    buffer, sizeof(buffer));
    if (!Result(code, buffer, error)) return false;
    jsonOut.assign(out.c_str());
    return true;
}

bool PpCoreCheckConfig(const std::string &config, const std::string &workDir, std::string &error)
{
    std::string cfg = config;
    std::string dir = workDir;
    char buffer[512] = {0};
    return Result(PpBoxCheckConfig(cfg.data(), dir.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreGetMode(std::string &jsonOut, std::string &error)
{
    std::string out(64 * 1024, '\0');
    char buffer[512] = {0};
    const int32_t code = PpBoxGetMode(out.data(), static_cast<int32_t>(out.size()), buffer, sizeof(buffer));
    if (!Result(code, buffer, error)) return false;
    jsonOut.assign(out.c_str());
    return true;
}

bool PpCoreSetMode(const std::string &mode, std::string &error)
{
    std::string req = mode;
    char buffer[512] = {0};
    return Result(PpBoxSetMode(req.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreResetNetwork(std::string &error)
{
    char buffer[512] = {0};
    return Result(PpBoxResetNetwork(buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreSetLocalDns(const std::string &serversJson, std::string &error)
{
    std::string req = serversJson;
    char buffer[512] = {0};
    return Result(PpBoxSetLocalDns(req.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCorePause(std::string &error)
{
    char buffer[512] = {0};
    return Result(PpBoxPause(buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreWake(std::string &error)
{
    char buffer[512] = {0};
    return Result(PpBoxWake(buffer, sizeof(buffer)), buffer, error);
}
