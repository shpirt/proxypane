#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef int32_t (*pp_box_protect_fn)(int32_t fd);
typedef void (*pp_box_log_fn)(int32_t level, const char *message);
extern void PpBoxSetCallbacks(pp_box_protect_fn protect, pp_box_log_fn logFn);
extern int64_t PpBoxMetric(int32_t kind);
extern int32_t PpBoxStart(int32_t tunFd, char* config, char* workDir, char* errBuf, int32_t errLen);
extern int32_t PpBoxClose(char* errBuf, int32_t errLen);
extern int32_t PpBoxListGroups(int32_t offset, int32_t limit, char* outBuf, int32_t outLen, char* errBuf, int32_t errLen);
extern int32_t PpBoxSelectNode(char* groupId, char* nodeId, char* errBuf, int32_t errLen);
extern int32_t PpBoxProbe(char* reqJson, char* outBuf, int32_t outLen, char* errBuf, int32_t errLen);
extern int32_t PpBoxConnections(char* reqJson, char* outBuf, int32_t outLen, char* errBuf, int32_t errLen);
extern int32_t PpBoxCheckConfig(char* config, char* workDir, char* errBuf, int32_t errLen);
extern int32_t PpBoxGetMode(char* outBuf, int32_t outLen, char* errBuf, int32_t errLen);
extern int32_t PpBoxSetMode(char* mode, char* errBuf, int32_t errLen);
extern int32_t PpBoxResetNetwork(char* errBuf, int32_t errLen);
extern int32_t PpBoxSetLocalDns(char* serversJson, char* errBuf, int32_t errLen);
extern int32_t PpBoxPause(char* errBuf, int32_t errLen);
extern int32_t PpBoxWake(char* errBuf, int32_t errLen);

#ifdef __cplusplus
}
#endif
