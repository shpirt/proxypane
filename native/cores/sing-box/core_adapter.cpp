// The pinned ABI supplies types only. No Go symbol is linked into the bridge.
#include "core_adapter.h"
#include "core_loader.h"
#include "pp_box_abi.h"

#include <dlfcn.h>

const char *PpCoreId() { return "sing-box"; }
const char *PpCoreFamilyId() { return "sing-box"; }
const char *PpCoreAbi() { return "pp-box-6"; }

namespace {
struct BoxApi {
    decltype(&PpBoxSetCallbacks) SetCallbacks = nullptr;
    decltype(&PpBoxMetric) Metric = nullptr;
    decltype(&PpBoxStart) Start = nullptr;
    decltype(&PpBoxClose) Close = nullptr;
    decltype(&PpBoxListGroups) ListGroups = nullptr;
    decltype(&PpBoxSelectNode) SelectNode = nullptr;
    decltype(&PpBoxProbe) Probe = nullptr;
    decltype(&PpBoxConnections) Connections = nullptr;
    decltype(&PpBoxCheckConfig) CheckConfig = nullptr;
    decltype(&PpBoxGetMode) GetMode = nullptr;
    decltype(&PpBoxSetMode) SetMode = nullptr;
    decltype(&PpBoxResetNetwork) ResetNetwork = nullptr;
    decltype(&PpBoxSetLocalDns) SetLocalDns = nullptr;
    decltype(&PpBoxPause) Pause = nullptr;
    decltype(&PpBoxWake) Wake = nullptr;
};

bool Resolve(BoxApi &api)
{
    void *handle = dlopen(PP_CORE_LIBRARY, RTLD_NOW | RTLD_LOCAL);
    if (!handle) return false;
#define BIND(name) if (!(api.name = reinterpret_cast<decltype(api.name)>(dlsym(handle, "PpBox" #name)))) return false
    BIND(SetCallbacks);
    BIND(Metric);
    BIND(Start);
    BIND(Close);
    BIND(ListGroups);
    BIND(SelectNode);
    BIND(Probe);
    BIND(Connections);
    BIND(CheckConfig);
    BIND(GetMode);
    BIND(SetMode);
    BIND(ResetNetwork);
    BIND(SetLocalDns);
    BIND(Pause);
    BIND(Wake);
#undef BIND
    return true;
}

using Loader = proxypane::CoreLoader<BoxApi>;
Loader box(Resolve);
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

bool PpCoreEnsureLoaded() { return box.Ensure(); }

const char *PpCoreLoadState()
{
    switch (box.Status()) {
        case Loader::State::Idle: return "idle";
        case Loader::State::Loading: return "loading";
        case Loader::State::Ready: return "ready";
        default: return "failed";
    }
}

void PpCoreSetCallbacks(PpCoreProtectFn protect, PpCoreLogFn log)
{
    g_log.store(log);
    box.Ready()->SetCallbacks(protect, ForwardLog);
}

bool PpCoreStart(int32_t tunFd, std::string config, std::string workDir, std::string &error)
{
    char buffer[512] = {0};
    // The ABI borrows mutable strings for this call.
    return Result(box.Ready()->Start(tunFd, config.data(), workDir.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreClose(std::string &error)
{
    char buffer[512] = {0};
    if (!box.Ready()) return true; // Start aborted before entering Go.
    // The Go owner keeps New/Start/Close failures uncertain and repeats the failure on every call.
    return Result(box.Ready()->Close(buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreListGroups(int32_t offset, int32_t limit, std::string &jsonOut, std::string &error)
{
    std::string out(256 * 1024, '\0');
    char buffer[512] = {0};
    const int32_t code = box.Ready()->ListGroups(offset, limit, out.data(), static_cast<int32_t>(out.size()),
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
    return Result(box.Ready()->SelectNode(gid.data(), nid.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreProbe(const std::string &requestJson, std::string &jsonOut, std::string &error)
{
    std::string req = requestJson;
    std::string out(256 * 1024, '\0');
    char buffer[512] = {0};
    const int32_t code = box.Ready()->Probe(req.data(), out.data(), static_cast<int32_t>(out.size()),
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
    const int32_t code = box.Ready()->Connections(req.data(), out.data(), static_cast<int32_t>(out.size()),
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
    return Result(box.Ready()->CheckConfig(cfg.data(), dir.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreGetMode(std::string &jsonOut, std::string &error)
{
    std::string out(64 * 1024, '\0');
    char buffer[512] = {0};
    const int32_t code = box.Ready()->GetMode(out.data(), static_cast<int32_t>(out.size()), buffer, sizeof(buffer));
    if (!Result(code, buffer, error)) return false;
    jsonOut.assign(out.c_str());
    return true;
}

bool PpCoreSetMode(const std::string &mode, std::string &error)
{
    std::string req = mode;
    char buffer[512] = {0};
    return Result(box.Ready()->SetMode(req.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreResetNetwork(std::string &error)
{
    char buffer[512] = {0};
    return Result(box.Ready()->ResetNetwork(buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreSetLocalDns(const std::string &serversJson, std::string &error)
{
    std::string req = serversJson;
    char buffer[512] = {0};
    return Result(box.Ready()->SetLocalDns(req.data(), buffer, sizeof(buffer)), buffer, error);
}

bool PpCorePause(std::string &error)
{
    char buffer[512] = {0};
    return Result(box.Ready()->Pause(buffer, sizeof(buffer)), buffer, error);
}

bool PpCoreWake(std::string &error)
{
    char buffer[512] = {0};
    return Result(box.Ready()->Wake(buffer, sizeof(buffer)), buffer, error);
}
