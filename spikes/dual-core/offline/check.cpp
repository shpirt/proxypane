// Appended to A's bridge to reuse its library mapping observation.
#include <AbilityKit/native_child_process.h>
#include <sys/stat.h>
#include <string>

namespace {
int CheckPair(const char *dir)
{
    struct stat st{};
    if (!dir || dir[0] != '/' || stat(dir, &st) != 0 || !S_ISDIR(st.st_mode)) return -10;
    if (Mapped() != 0) return -11;
    void *handle = dlopen(BOX, RTLD_NOW | RTLD_LOCAL);
    if (!handle || Mapped() != 1) return -12;
    using Check = int32_t (*)(char *, char *, char *, int32_t);
    auto check = reinterpret_cast<Check>(dlsym(handle, "PpBoxCheckConfig"));
    if (!check) return -13;
    char good[] = R"({"outbounds":[{"type":"direct","tag":"out"}]})";
    char bad[] = R"({"outbounds":[{"type":"m4-invalid","tag":"out"}]})";
    char error[512]{};
    std::string work(dir);
    const int valid = check(good, work.data(), error, sizeof(error));
    const int invalid = check(bad, work.data(), error, sizeof(error));
    const int repeat = check(good, work.data(), error, sizeof(error));
    OH_LOG_Print(LOG_APP, LOG_INFO, 0, "PPOffline",
        "pid=%{public}d valid=%{public}d invalid=%{public}d repeat=%{public}d",
        getpid(), valid, invalid, repeat);
    return valid == 0 && invalid == -1 && repeat == 0 && Mapped() == 1 ? 0 : -14;
}
}

extern "C" __attribute__((visibility("default"))) void CheckOffline(NativeChildProcess_Args args)
{
    const int before = Mapped();
    const int result = CheckPair(args.entryParams);
    OH_LOG_Print(LOG_APP, LOG_INFO, 0, "PPOffline",
        "pid=%{public}d before=%{public}d after=%{public}d result=%{public}d",
        getpid(), before, Mapped(), result);
}
