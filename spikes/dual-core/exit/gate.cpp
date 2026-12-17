// Probe B only. The UI samples a private stable inode and the last observed
// Extension PID. No signal is sent. Any unobservable state fails closed.
#include "napi/native_api.h"
#include <mutex>
#include <cerrno>
#include <climits>
#include <csignal>
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>

namespace {
int held = -1;
bool attempted = false;

int Gate(const char *path, int pid, int action)
{
    static std::mutex mutex;
    std::lock_guard<std::mutex> guard(mutex);
    if (action == 2 && held >= 0) { // fault: release while still alive
        const int fd = held;
        held = -1;
        return close(fd) == 0 ? 0 : -1;
    }
    if (action == 3 && held >= 0) _exit(73); // abrupt death of this test Extension only
    if (action != 0 && action != 1) return -1;
    if (pid < 0 || (action == 0 && pid == 0)) return -1;
    if (action == 1) {
        if (attempted) return -1;
        attempted = true;
    }
    int fd = open(path, O_RDWR | O_CLOEXEC | O_NOFOLLOW | (action == 1 ? O_CREAT : 0), 0600);
    if (fd < 0) return -1;
    int bits = 0;
    if (flock(fd, LOCK_EX | LOCK_NB) != 0) bits = errno == EWOULDBLOCK ? 2 : -1;
    if (pid > 0) {
        if (kill(pid, 0) == 0) bits |= 1;
        else if (errno != ESRCH) bits = -1;
    }
    if (bits == 0 && action == 1) {
        held = fd; // normal path: retained until process exit, including onDestroy
        return 0;
    }
    return close(fd) == 0 ? bits : -1;
}
}

napi_value ExitGate(napi_env env, napi_callback_info info)
{
    napi_value args[3]{}, out = nullptr;
    size_t count = 3, length = 0;
    char path[PATH_MAX];
    int32_t pid = 0, action = 0;
    int result = -1;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) == napi_ok && count == 3 &&
        napi_get_value_string_utf8(env, args[0], path, sizeof(path), &length) == napi_ok &&
        length > 0 && length < sizeof(path) - 1 &&
        napi_get_value_int32(env, args[1], &pid) == napi_ok &&
        napi_get_value_int32(env, args[2], &action) == napi_ok) {
        result = Gate(path, pid, action);
    }
    napi_create_int32(env, result, &out);
    return out;
}
