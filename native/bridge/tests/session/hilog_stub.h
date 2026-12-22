#pragma once

#include <cstdlib>
#include <cstring>

// Exercise the OHOS branch with the fake core emitting every level, including a synthetic
// credential. Only a fixed teardown event is allowed. Never echo rejected messages.
enum LogLevel { LOG_DEBUG = 3, LOG_INFO, LOG_WARN, LOG_ERROR, LOG_FATAL };
constexpr int LOG_APP = 0;
inline int OH_LOG_Print(int, LogLevel level, unsigned domain, const char *tag, const char *format, ...)
{
    if (level != LOG_WARN || domain != 0xD405 || std::strcmp(tag, "PPNative") != 0 ||
        std::strcmp(format, "Session environment exited") != 0) {
        std::abort();
    }
    return 0;
}
