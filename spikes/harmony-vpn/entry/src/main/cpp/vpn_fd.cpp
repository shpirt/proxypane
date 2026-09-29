#include "vpn_fd.h"

#include <cerrno>
#include <cmath>
#include <cstdint>
#include <fcntl.h>
#include <limits>
#include <string>
#include <csignal>
#include <sys/socket.h>
#include <sys/stat.h>

napi_value InspectVpnFd(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok) {
        napi_throw_error(env, "VPN_FD_ARGUMENT_READ", "Cannot read descriptor argument");
        return nullptr;
    }
    napi_valuetype type = napi_undefined;
    double value = -1;
    if (argc != 1 || napi_typeof(env, args[0], &type) != napi_ok || type != napi_number ||
        napi_get_value_double(env, args[0], &value) != napi_ok || !std::isfinite(value) ||
        std::trunc(value) != value || value < 0 || value > std::numeric_limits<int>::max()) {
        napi_throw_type_error(env, "VPN_FD_ARGUMENT", "inspectVpnFd requires one nonnegative int32 descriptor");
        return nullptr;
    }

    // Both queries are read-only. Some devices deny fstat for TUN descriptors;
    // F_GETFD separately observes descriptor validity without requiring metadata.
    const int flags = fcntl(static_cast<int>(value), F_GETFD);
    const int descriptorError = flags >= 0 ? 0 : errno;
    struct stat status {};
    const bool metadataAvailable = fstat(static_cast<int>(value), &status) == 0;
    const int metadataError = metadataAvailable ? 0 : errno;
    const std::string device = metadataAvailable ? std::to_string(static_cast<uint64_t>(status.st_dev)) : "";
    const std::string inode = metadataAvailable ? std::to_string(static_cast<uint64_t>(status.st_ino)) : "";
    const std::string json = std::string("{\"version\":2,\"fdFlags\":") + std::to_string(flags) +
        ",\"fcntlErrno\":" + std::to_string(descriptorError) +
        ",\"statErrno\":" + std::to_string(metadataError) + ",\"device\":\"" + device +
        "\",\"inode\":\"" + inode + "\",\"character\":" +
        (metadataAvailable && S_ISCHR(status.st_mode) ? "true" : "false") + "}";
    napi_value result = nullptr;
    if (napi_create_string_utf8(env, json.c_str(), json.size(), &result) != napi_ok) {
        napi_throw_error(env, "VPN_FD_RESULT", "Cannot create descriptor observation");
        return nullptr;
    }
    return result;
}

napi_value PeerCredentials(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2] = {nullptr, nullptr};
    double value = -1;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 1 ||
        napi_get_value_double(env, args[0], &value) != napi_ok || !std::isfinite(value) ||
        std::trunc(value) != value || value < 0 || value > std::numeric_limits<int>::max()) {
        napi_throw_type_error(env, "PEER_CRED_ARGUMENT", "peerCredentials requires one nonnegative int32 descriptor");
        return nullptr;
    }
    // The kernel records these credentials at connect(); a client cannot choose them.
    struct ucred credentials {};
    socklen_t size = sizeof(credentials);
    const bool ok = getsockopt(static_cast<int>(value), SOL_SOCKET, SO_PEERCRED, &credentials, &size) == 0 &&
                    size == sizeof(credentials);
    const int error = ok ? 0 : (errno ? errno : EINVAL);
    const std::string json = std::string("{\"version\":1,\"pid\":") +
        std::to_string(ok ? static_cast<long long>(credentials.pid) : -1) +
        ",\"uid\":" + std::to_string(ok ? static_cast<long long>(credentials.uid) : -1) +
        ",\"gid\":" + std::to_string(ok ? static_cast<long long>(credentials.gid) : -1) +
        ",\"errno\":" + std::to_string(error) + "}";
    napi_value result = nullptr;
    if (napi_create_string_utf8(env, json.c_str(), json.size(), &result) != napi_ok) {
        napi_throw_error(env, "PEER_CRED_RESULT", "Cannot create peer credential observation");
        return nullptr;
    }
    return result;
}

napi_value KillSelf(napi_env, napi_callback_info)
{
    raise(SIGKILL);
    return nullptr;
}

napi_value ShutdownSocket(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2] = {nullptr, nullptr};
    double value = -1;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 1 ||
        napi_get_value_double(env, args[0], &value) != napi_ok || !std::isfinite(value) ||
        std::trunc(value) != value || value < 0 || value > std::numeric_limits<int>::max()) {
        napi_throw_type_error(env, "SHUTDOWN_ARGUMENT", "shutdownSocket requires one nonnegative int32 descriptor");
        return nullptr;
    }
    const int result = shutdown(static_cast<int>(value), SHUT_RDWR) == 0 ? 0 : errno;
    napi_value out = nullptr;
    napi_create_int32(env, result, &out);
    return out;
}
