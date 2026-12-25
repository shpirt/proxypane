// Simulate the phone's Release sandbox in the cross-process tests. A live
// peer can reject signal probes even when it shares our application UID.
#include <cerrno>
#include <csignal>

namespace {
[[maybe_unused]] int DenySignal(pid_t, int)
{
    errno = EACCES;
    return -1;
}
}

#define kill DenySignal
#include "../../core_handoff.cpp"
#undef kill
