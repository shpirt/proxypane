#pragma once

#include <cstdint>
#include <string>

// Compile-time core adapter seam. Each core under native/cores/<coreId>/ implements these; the build
// compiles exactly one implementation (see apps/harmony/build.py). The full CoreAdapter C ABI is
// defined in M2-002 and replaces this minimal descriptor.
const char *PpCoreId();
const char *PpCoreFamilyId();
const char *PpCoreAbi();
// True once a symbol of the core library has actually been resolved and called.
bool PpCoreLinked();

// Session seam. The core hosts one instance per process and its callbacks are process-wide; only
// native/bridge/session calls these. Callbacks may run on any core thread and stay installed.
// protect returns 0 only after the platform protect call for fd has actually succeeded.
using PpCoreProtectFn = int32_t (*)(int32_t fd);
enum PpCoreLogLevel : int32_t {
    kPpLogError = 0, kPpLogWarn = 1, kPpLogInfo = 2, kPpLogDebug = 3,
    kPpLogTrace = 4, kPpLogFatal = 5, kPpLogPanic = 6
};
using PpCoreLogFn = void (*)(int32_t level, const char *message); // level: PpCoreLogLevel
void PpCoreSetCallbacks(PpCoreProtectFn protect, PpCoreLogFn log);
// Blocking. Borrows tunFd (the platform keeps the original). On failure the core may retain cleanup
// it cannot confirm; PpCoreClose then reports it.
bool PpCoreStart(int32_t tunFd, std::string config, std::string workDir, std::string &error);
// Blocking. Succeeds when the core holds nothing (including before any start). Uncertain cleanup
// keeps failing on every call; it is resolved only by process termination.
bool PpCoreClose(std::string &error);

// Runtime node group / selection / probe controls (pp-box-2+). Only valid while session is running.
bool PpCoreListGroups(int32_t offset, int32_t limit, std::string &jsonOut, std::string &error);
bool PpCoreSelectNode(const std::string &groupId, const std::string &nodeId, std::string &error);
bool PpCoreProbe(const std::string &requestJson, std::string &jsonOut, std::string &error);
bool PpCoreConnections(const std::string &requestJson, std::string &jsonOut, std::string &error);

// Offline config validation (stateless) and runtime mode / network reset / local DNS controls (pp-box-4+).
bool PpCoreCheckConfig(const std::string &config, const std::string &workDir, std::string &error);
bool PpCoreGetMode(std::string &jsonOut, std::string &error);
bool PpCoreSetMode(const std::string &mode, std::string &error);
bool PpCoreResetNetwork(std::string &error);
bool PpCoreSetLocalDns(const std::string &serversJson, std::string &error);
bool PpCorePause(std::string &error);
bool PpCoreWake(std::string &error);
