// sing-box implementation of the compile-time core seam. The library and header come from the
// pinned build in config/cores.json (pp-box-1 ABI), validated by apps/harmony/build.py.
#include "core_adapter.h"

#include <atomic>
#include <cstdint>

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function"
#pragma clang diagnostic ignored "-Wunused-variable"
#include "libppsingbox.h"
#pragma clang diagnostic pop

const char *PpCoreId() { return "sing-box"; }
const char *PpCoreFamilyId() { return "sing-box"; }
const char *PpCoreAbi() { return "pp-box-1"; }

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
    if (log) log(level <= 2 ? kPpLogError : level == 3 ? kPpLogWarn : kPpLogInfo, message ? message : "");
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
