#include "tcp_probe.h"
#include "tcp_probe_engine.h"
#include <cmath>
#include <cstdint>
#include <map>
#include <memory>
#include <new>
#include <stdexcept>
#include <string>

namespace {
constexpr size_t kMaxProbes = 4;
struct Owner {
    std::map<uint32_t, std::shared_ptr<pp::tcp::Probe>> probes;
    uint32_t nextId = 1;
    bool closing = false;
};
using Holder = std::shared_ptr<Owner>;
struct Work {
    Holder owner;
    std::shared_ptr<pp::tcp::Probe> probe; // Null for an HTTP trace request.
    std::string address, host, path, dnsName; // dnsName set: DNS-over-UDP query.
    std::string resolveName;                  // Set: system resolution.
    std::string bindInterface, bindMethod;    // bindMethod set: bound UDP query (experiment).
    int port = 0;
    uint32_t maxBytes = 0; // Set: counted HTTP download (throughput sampling).
    std::string result, error;
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
};

napi_value Fail(napi_env env, const char *message)
{
    napi_throw_error(env, "TCP_PROBE", message);
    return nullptr;
}
napi_value Text(napi_env env, const std::string &text)
{
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, text.c_str(), text.size(), &value) != napi_ok) return nullptr;
    return value;
}
Holder Read(napi_env env, napi_callback_info info, size_t &argc, napi_value *args)
{
    void *data = nullptr;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, &data) != napi_ok || !data) return {};
    return *static_cast<Holder *>(data);
}
bool Integer(napi_env env, napi_value value, uint32_t &out, uint32_t minimum, uint32_t maximum)
{
    double number;
    if (napi_get_value_double(env, value, &number) != napi_ok || !std::isfinite(number) ||
        std::trunc(number) != number || number < minimum || number > maximum) return false;
    out = static_cast<uint32_t>(number);
    return true;
}
bool String(napi_env env, napi_value value, std::string &out, size_t maximum)
{
    char buffer[64];
    size_t size = 0;
    if (maximum >= sizeof(buffer) || napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok ||
        size == 0 || size > maximum) return false;
    if (napi_get_value_string_utf8(env, value, buffer, sizeof(buffer), &size) != napi_ok) return false;
    out.assign(buffer, size);
    return true;
}
std::shared_ptr<pp::tcp::Probe> Find(const Holder &owner, napi_env env, napi_value value, uint32_t &id)
{
    if (!Integer(env, value, id, 1, INT32_MAX)) return {};
    const auto found = owner->probes.find(id);
    return found == owner->probes.end() ? nullptr : found->second;
}

void Cleanup(void *data)
{
    std::unique_ptr<Holder> holder(static_cast<Holder *>(data));
    (*holder)->closing = true;
    // Unrun probes close their unconnected sockets; a running probe is owned by its work item.
    (*holder)->probes.clear();
}
void Execute(napi_env, void *data)
{
    auto *work = static_cast<Work *>(data);
    try {
        work->result = work->probe ? work->probe->Run() :
            !work->bindMethod.empty() ? pp::tcp::BoundUdpQuery(work->address, work->port, work->dnsName,
                                                               work->bindInterface, work->bindMethod) :
            !work->dnsName.empty() ? pp::tcp::DnsQuery(work->address, work->port, work->dnsName) :
            !work->resolveName.empty() ? pp::tcp::Resolve(work->resolveName) :
            work->maxBytes > 0 ? pp::tcp::HttpDownload(work->address, work->port, work->host, work->path, work->maxBytes) :
            pp::tcp::HttpGet(work->address, work->port, work->host, work->path);
    }
    catch (const std::exception &error) { work->error = error.what(); }
}
void Complete(napi_env env, napi_status status, void *data)
{
    std::unique_ptr<Work> work(static_cast<Work *>(data));
    if (env) napi_delete_async_work(env, work->work);
    if (!env || work->owner->closing) return;
    const bool success = status == napi_ok && work->error.empty();
    napi_value value = Text(env, success ? work->result :
        (work->error.empty() ? "TCP work cancelled; socket state UNKNOWN" : work->error));
    if (!value) {
        bool pending = false;
        if (napi_is_exception_pending(env, &pending) == napi_ok && pending)
            napi_get_and_clear_last_exception(env, &value);
        if (!value) napi_get_undefined(env, &value);
        if (!value || napi_reject_deferred(env, work->deferred, value) != napi_ok)
            Fail(env, "TCP failure delivery is unconfirmed");
        return;
    }
    const napi_status result = success ? napi_resolve_deferred(env, work->deferred, value) :
                                        napi_reject_deferred(env, work->deferred, value);
    if (result != napi_ok) Fail(env, "TCP result delivery is unconfirmed");
}

napi_value Prepare(napi_env env, napi_callback_info info)
{
    size_t argc = 4;
    napi_value args[4];
    auto owner = Read(env, info, argc, args);
    std::string address, marker;
    uint32_t port;
    if (!owner || argc != 3 || !String(env, args[0], address, 15) || !Integer(env, args[1], port, 1, 65535) ||
        !String(env, args[2], marker, 36))
        return Fail(env, "Expected IPv4 literal, TCP port and lowercase UUID marker");
    if (owner->closing || owner->probes.size() >= kMaxProbes) return Fail(env, "TCP probe limit reached");
    if (owner->nextId > INT32_MAX) return Fail(env, "TCP probe IDs exhausted");
    napi_value result = nullptr;
    if (napi_create_uint32(env, owner->nextId, &result) != napi_ok) return Fail(env, "Cannot create TCP probe ID");
    try {
        auto probe = pp::tcp::Probe::Prepare(address, static_cast<int>(port), marker);
        owner->probes.emplace(owner->nextId++, std::move(probe));
    } catch (const std::exception &error) { return Fail(env, error.what()); }
    return result;
}
napi_value Descriptor(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    auto owner = Read(env, info, argc, args);
    uint32_t id;
    std::shared_ptr<pp::tcp::Probe> probe;
    if (!owner || argc != 1 || !(probe = Find(owner, env, args[0], id))) return Fail(env, "Unknown TCP probe ID");
    const int fd = probe->Descriptor();
    napi_value result = nullptr;
    if (fd < 0 || napi_create_int32(env, fd, &result) != napi_ok) return Fail(env, "TCP socket unavailable");
    return result;
}
napi_value Bind(napi_env env, napi_callback_info info)
{
    size_t argc = 4;
    napi_value args[4];
    auto owner = Read(env, info, argc, args);
    uint32_t id;
    std::string name, method;
    std::shared_ptr<pp::tcp::Probe> probe;
    if (!owner || argc != 3 || !(probe = Find(owner, env, args[0], id)) || !String(env, args[1], name, 15) ||
        !String(env, args[2], method, 7) || (method != "device" && method != "index" && method != "address"))
        return Fail(env, "Expected TCP probe ID, interface name and device|index|address");
    const std::string outcome = probe->Bind(name, method);
    napi_value result = nullptr;
    if (napi_create_string_utf8(env, outcome.c_str(), outcome.size(), &result) != napi_ok)
        return Fail(env, "Cannot create bind result");
    return result;
}
napi_value Settle(napi_env env, napi_callback_info info)
{
    size_t argc = 3;
    napi_value args[3];
    auto owner = Read(env, info, argc, args);
    uint32_t id;
    std::string name;
    std::shared_ptr<pp::tcp::Probe> probe;
    if (!owner || argc != 2 || !(probe = Find(owner, env, args[0], id)) || !String(env, args[1], name, 11))
        return Fail(env, "Expected TCP probe ID and outcome");
    pp::tcp::Probe::Outcome outcome;
    if (name == "protected") outcome = pp::tcp::Probe::Outcome::Protected;
    else if (name == "unprotected") outcome = pp::tcp::Probe::Outcome::Unprotected;
    else if (name == "rejected") outcome = pp::tcp::Probe::Outcome::Rejected;
    else return Fail(env, "Unknown TCP protection outcome");
    if (!probe->Settle(outcome)) return Fail(env, "TCP protection already settled");
    napi_value result = nullptr;
    napi_get_undefined(env, &result);
    return result;
}
napi_value Run(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    auto owner = Read(env, info, argc, args);
    uint32_t id;
    std::shared_ptr<pp::tcp::Probe> probe;
    if (!owner || argc != 1 || !(probe = Find(owner, env, args[0], id))) return Fail(env, "Unknown TCP probe ID");
    if (owner->closing) return Fail(env, "Environment closing");
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    if (!work) return Fail(env, "Cannot allocate TCP work");
    work->owner = owner;
    work->probe = probe;
    napi_value name = Text(env, "TcpProbeWork");
    if (!name || napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok)
        return Fail(env, "Cannot prepare TCP work");
    napi_value promise = nullptr;
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Fail(env, "Cannot create TCP promise");
    }
    if (napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        // The probe stays registered; its destructor closes the unconnected socket.
        napi_value reason = Text(env, "Cannot queue TCP work; not connected");
        if (!reason || napi_reject_deferred(env, work->deferred, reason) != napi_ok)
            Fail(env, "TCP queue failure delivery unconfirmed");
        return promise;
    }
    owner->probes.erase(id); // The queued work now holds the only reference.
    work.release();
    return promise;
}
napi_value Http(napi_env env, napi_callback_info info)
{
    size_t argc = 5;
    napi_value args[5];
    auto owner = Read(env, info, argc, args);
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    uint32_t port;
    if (!owner || !work || argc != 4 || !String(env, args[0], work->address, 45) ||
        !Integer(env, args[1], port, 1, 65535) || !String(env, args[2], work->host, 63) ||
        !String(env, args[3], work->path, 63))
        return Fail(env, "Expected IPv4 or IPv6 literal, port, Host header and path");
    if (owner->closing) return Fail(env, "Environment closing");
    work->owner = owner;
    work->port = static_cast<int>(port);
    napi_value name = Text(env, "HttpProbeWork"), promise = nullptr;
    if (!name || napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok)
        return Fail(env, "Cannot prepare HTTP work");
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
        napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Fail(env, "Cannot queue HTTP work");
    }
    work.release();
    return promise;
}
napi_value Download(napi_env env, napi_callback_info info)
{
    size_t argc = 6;
    napi_value args[6];
    auto owner = Read(env, info, argc, args);
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    uint32_t port, maxBytes;
    if (!owner || !work || argc != 5 || !String(env, args[0], work->address, 15) ||
        !Integer(env, args[1], port, 1, 65535) || !String(env, args[2], work->host, 63) ||
        !String(env, args[3], work->path, 63) || !Integer(env, args[4], maxBytes, 1, 512u << 20))
        return Fail(env, "Expected IPv4 literal, port, Host header, path and byte limit");
    if (owner->closing) return Fail(env, "Environment closing");
    work->owner = owner;
    work->port = static_cast<int>(port);
    work->maxBytes = maxBytes;
    napi_value name = Text(env, "HttpDownloadWork"), promise = nullptr;
    if (!name || napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok)
        return Fail(env, "Cannot prepare HTTP download work");
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
        napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Fail(env, "Cannot queue HTTP download work");
    }
    work.release();
    return promise;
}
napi_value Dns(napi_env env, napi_callback_info info)
{
    size_t argc = 4;
    napi_value args[4];
    auto owner = Read(env, info, argc, args);
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    uint32_t port;
    if (!owner || !work || argc != 3 || !String(env, args[0], work->address, 15) ||
        !Integer(env, args[1], port, 1, 65535) || !String(env, args[2], work->dnsName, 63))
        return Fail(env, "Expected IPv4 literal, port and query name");
    if (owner->closing) return Fail(env, "Environment closing");
    work->owner = owner;
    work->port = static_cast<int>(port);
    napi_value name = Text(env, "DnsProbeWork"), promise = nullptr;
    if (!name || napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok)
        return Fail(env, "Cannot prepare DNS work");
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
        napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Fail(env, "Cannot queue DNS work");
    }
    work.release();
    return promise;
}
napi_value BoundUdp(napi_env env, napi_callback_info info)
{
    size_t argc = 6;
    napi_value args[6];
    auto owner = Read(env, info, argc, args);
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    uint32_t port;
    if (!owner || !work || argc != 5 || !String(env, args[0], work->address, 15) ||
        !Integer(env, args[1], port, 1, 65535) || !String(env, args[2], work->dnsName, 63) ||
        !String(env, args[3], work->bindInterface, 15) || !String(env, args[4], work->bindMethod, 7) ||
        (work->bindMethod != "none" && work->bindMethod != "device" && work->bindMethod != "index" &&
         work->bindMethod != "address"))
        return Fail(env, "Expected IPv4 literal, port, query name, interface and none|device|index|address");
    if (owner->closing) return Fail(env, "Environment closing");
    work->owner = owner;
    work->port = static_cast<int>(port);
    napi_value name = Text(env, "BoundUdpWork"), promise = nullptr;
    if (!name || napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok)
        return Fail(env, "Cannot prepare UDP work");
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
        napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Fail(env, "Cannot queue UDP work");
    }
    work.release();
    return promise;
}
napi_value ResolveName(napi_env env, napi_callback_info info)
{
    size_t argc = 2;
    napi_value args[2];
    auto owner = Read(env, info, argc, args);
    std::unique_ptr<Work> work(new (std::nothrow) Work);
    if (!owner || !work || argc != 1 || !String(env, args[0], work->resolveName, 63))
        return Fail(env, "Expected host name");
    if (owner->closing) return Fail(env, "Environment closing");
    work->owner = owner;
    napi_value name = Text(env, "ResolveWork"), promise = nullptr;
    if (!name || napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->work) != napi_ok)
        return Fail(env, "Cannot prepare resolve work");
    if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
        napi_queue_async_work(env, work->work) != napi_ok) {
        napi_delete_async_work(env, work->work);
        return Fail(env, "Cannot queue resolve work");
    }
    work.release();
    return promise;
}
napi_value Unused(napi_env env, napi_callback_info)
{
    napi_value result = nullptr;
    if (napi_create_int32(env, pp::tcp::UnusedDescriptor(), &result) != napi_ok)
        return Fail(env, "Cannot create descriptor number");
    return result;
}
}

bool RegisterTcpProbe(napi_env env, napi_value exports)
{
    auto holder = new (std::nothrow) Holder;
    if (!holder) return false;
    try { *holder = std::make_shared<Owner>(); }
    catch (...) { delete holder; return false; }
    if (napi_add_env_cleanup_hook(env, Cleanup, holder) != napi_ok) { delete holder; return false; }
    napi_property_descriptor properties[] = {
        {"tcpProbePrepare", nullptr, Prepare, nullptr, nullptr, nullptr, napi_default, holder},
        {"tcpProbeDescriptor", nullptr, Descriptor, nullptr, nullptr, nullptr, napi_default, holder},
        {"tcpProbeSettle", nullptr, Settle, nullptr, nullptr, nullptr, napi_default, holder},
        {"tcpProbeBind", nullptr, Bind, nullptr, nullptr, nullptr, napi_default, holder},
        {"tcpProbeRun", nullptr, Run, nullptr, nullptr, nullptr, napi_default, holder},
        {"tcpProbeUnusedFd", nullptr, Unused, nullptr, nullptr, nullptr, napi_default, holder},
        {"httpProbeGet", nullptr, Http, nullptr, nullptr, nullptr, napi_default, holder},
        {"httpProbeDownload", nullptr, Download, nullptr, nullptr, nullptr, napi_default, holder},
        {"udpDnsQuery", nullptr, Dns, nullptr, nullptr, nullptr, napi_default, holder},
        {"udpBoundQuery", nullptr, BoundUdp, nullptr, nullptr, nullptr, napi_default, holder},
        {"resolveName", nullptr, ResolveName, nullptr, nullptr, nullptr, napi_default, holder}
    };
    return napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) == napi_ok;
}
