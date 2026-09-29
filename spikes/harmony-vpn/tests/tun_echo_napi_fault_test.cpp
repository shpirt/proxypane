// Host-only fault harness for production tun_echo.cpp against SDK declarations.
// The engine is a resource-state stub: this verifies bridge control flow, not
// TUN packets, real descriptors, ArkTS scheduling, or environment teardown.
#include "tun_echo.h"
#include "tun_echo_engine.h"
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <string>
#include <utility>
#include <vector>

static void Check(bool condition, const char *message) {
  if (!condition) {
    std::cerr << "FAIL: " << message << '\n';
    std::exit(1);
  }
}
static constexpr char kMarker[] = "01234567-89ab-4cde-8123-0123456789ab";

struct napi_value__ {
  napi_valuetype type = napi_undefined;
  double number = 0;
  std::string text;
  napi_deferred promise = nullptr;
};
struct napi_deferred__ {
  enum State { Pending, Resolved, Rejected } state = Pending;
  napi_value result = nullptr;
  bool consumed = false;
  std::function<void()> continuation;
};
struct napi_callback_info__ {
  std::vector<napi_value> args;
  void *data;
};
struct napi_async_work__ {
  napi_async_execute_callback execute;
  napi_async_complete_callback complete;
  void *data;
  bool queued = false, deleted = false, completed = false;
};
struct napi_env__ {
  enum TextFailure { None, Generic, Exception } failResultText = None;
  std::vector<std::unique_ptr<napi_value__>> values;
  std::vector<std::unique_ptr<napi_deferred__>> promises;
  std::vector<std::unique_ptr<napi_async_work__>> works;
  std::map<std::string, std::pair<napi_callback, void *>> exports;
  std::vector<std::pair<void (*)(void *), void *>> cleanup;
  bool failCreateWork = false, failQueueWork = false, failPromise = false;
  bool failUndefined = false, continueBeforeFailure = false;
  unsigned failResolve = 0, failReject = 0;
  size_t workCreates = 0, workDeletes = 0, resolveCalls = 0, rejectCalls = 0;
  std::string error;
  napi_value Value(napi_valuetype type) {
    values.push_back(std::make_unique<napi_value__>());
    values.back()->type = type;
    return values.back().get();
  }
};

struct EngineStub {
  size_t live = 0, starts = 0, cancels = 0, releases = 0, sends = 0;
  bool leaveUnreleased = false;
} engine;

namespace pp::tun {
struct Session::Impl { bool released = false; };
Session::Session(const std::string &, uint16_t) : impl_(std::make_unique<Impl>()) { ++engine.live; }
Session::~Session() { Stop(); --engine.live; }
std::shared_ptr<Session> Session::Start(int fd, const std::string &marker, uint16_t port) {
  Check(fd == 7 && marker == kMarker && port == 0, "validated fixture inputs reach engine");
  ++engine.starts;
  return std::shared_ptr<Session>(new Session(marker, port));
}
void Session::Cancel() { ++engine.cancels; }
void Session::Stop() {
  if (!impl_->released && !engine.leaveUnreleased) {
    impl_->released = true;
    ++engine.releases;
  }
}
bool Session::Released() const { return impl_->released; }
std::string Session::WatchSnapshot() const { return "{\"version\":1,\"packets\":0,\"syn\":0,\"sourcePorts\":[]}"; }
std::string Session::Snapshot() const {
  return impl_->released ?
    "{\"version\":1,\"state\":\"stopped\",\"readPackets\":0,\"writePackets\":0,\"rejectedPackets\":0,\"activeWorkers\":0,\"duplicateClosed\":true,\"wakeClosed\":true,\"error\":\"\"}" :
    "{\"version\":1,\"state\":\"failed\",\"readPackets\":0,\"writePackets\":0,\"rejectedPackets\":0,\"activeWorkers\":0,\"duplicateClosed\":false,\"wakeClosed\":false,\"error\":\"injected release unknown\"}";
}
std::string SendFixture(const std::string &marker) {
  Check(marker == kMarker, "validated fixture marker reaches sender");
  ++engine.sends;
  return "{\"version\":1,\"sent\":true,\"received\":true,\"closed\":true,\"error\":\"\"}";
}
} // namespace pp::tun

extern "C" {
napi_status napi_define_properties(napi_env env, napi_value, size_t count,
                                  const napi_property_descriptor *properties) {
  for (size_t i = 0; i < count; ++i)
    env->exports[properties[i].utf8name] = {properties[i].method, properties[i].data};
  return napi_ok;
}
napi_status napi_add_env_cleanup_hook(napi_env env, void (*hook)(void *), void *data) {
  env->cleanup.emplace_back(hook, data);
  return napi_ok;
}
napi_status napi_get_cb_info(napi_env, napi_callback_info info, size_t *argc,
                            napi_value *args, napi_value *, void **data) {
  const size_t copied = std::min(*argc, info->args.size());
  for (size_t i = 0; i < copied; ++i) args[i] = info->args[i];
  *argc = info->args.size();
  if (data) *data = info->data;
  return napi_ok;
}
napi_status napi_get_value_double(napi_env, napi_value value, double *out) {
  if (!value || value->type != napi_number) return napi_number_expected;
  *out = value->number;
  return napi_ok;
}
napi_status napi_create_uint32(napi_env env, uint32_t number, napi_value *out) {
  *out = env->Value(napi_number);
  (*out)->number = number;
  return napi_ok;
}
napi_status napi_get_value_string_utf8(napi_env, napi_value value, char *buffer,
                                      size_t capacity, size_t *length) {
  if (!value || value->type != napi_string) return napi_string_expected;
  *length = buffer ? std::min(value->text.size(), capacity ? capacity - 1 : 0) : value->text.size();
  if (buffer && capacity) {
    std::memcpy(buffer, value->text.data(), *length);
    buffer[*length] = '\0';
  }
  return napi_ok;
}
napi_status napi_create_string_utf8(napi_env env, const char *string, size_t size, napi_value *out) {
  const std::string text = size == NAPI_AUTO_LENGTH ? std::string(string) : std::string(string, size);
  if (env->failResultText != napi_env__::None && text.find("{\"version\":1,") == 0) {
    const auto failure = env->failResultText;
    env->failResultText = napi_env__::None;
    *out = nullptr;
    if (failure == napi_env__::Exception) {
      env->error = "Injected result allocation failure";
      return napi_pending_exception;
    }
    return napi_generic_failure;
  }
  *out = env->Value(napi_string);
  (*out)->text = text;
  return napi_ok;
}
napi_status napi_get_undefined(napi_env env, napi_value *out) {
  if (env->failUndefined) { env->failUndefined = false; *out = nullptr; return napi_generic_failure; }
  *out = env->Value(napi_undefined);
  return napi_ok;
}
napi_status napi_throw_error(napi_env env, const char *, const char *message) {
  env->error = message;
  return napi_ok;
}
napi_status napi_is_exception_pending(napi_env env, bool *pending) {
  *pending = !env->error.empty();
  return napi_ok;
}
napi_status napi_get_and_clear_last_exception(napi_env env, napi_value *out) {
  *out = env->Value(napi_string);
  (*out)->text = env->error;
  env->error.clear();
  return napi_ok;
}
napi_status napi_create_promise(napi_env env, napi_deferred *deferred, napi_value *promise) {
  if (env->failPromise) { env->failPromise = false; return napi_generic_failure; }
  env->promises.push_back(std::make_unique<napi_deferred__>());
  *deferred = env->promises.back().get();
  *promise = env->Value(napi_object);
  (*promise)->promise = *deferred;
  return napi_ok;
}
napi_status napi_resolve_deferred(napi_env env, napi_deferred deferred, napi_value value) {
  Check(!deferred->consumed && value, "resolve consumes a valid deferred exactly once");
  deferred->consumed = true;
  ++env->resolveCalls;
  if (env->failResolve) {
    --env->failResolve;
    // A non-ok result gives no reusable-token or no-side-effect guarantee.
    if (env->continueBeforeFailure && deferred->continuation) deferred->continuation();
    return napi_generic_failure;
  }
  deferred->state = napi_deferred__::Resolved;
  deferred->result = value;
  if (deferred->continuation) deferred->continuation();
  return napi_ok;
}
napi_status napi_reject_deferred(napi_env env, napi_deferred deferred, napi_value value) {
  Check(!deferred->consumed && value, "reject consumes a valid deferred exactly once");
  deferred->consumed = true;
  ++env->rejectCalls;
  if (env->failReject) {
    --env->failReject;
    if (env->continueBeforeFailure && deferred->continuation) deferred->continuation();
    return napi_generic_failure;
  }
  deferred->state = napi_deferred__::Rejected;
  deferred->result = value;
  if (deferred->continuation) deferred->continuation();
  return napi_ok;
}
napi_status napi_create_async_work(napi_env env, napi_value, napi_value,
                                  napi_async_execute_callback execute,
                                  napi_async_complete_callback complete,
                                  void *data, napi_async_work *out) {
  if (env->failCreateWork) { env->failCreateWork = false; return napi_generic_failure; }
  auto work = std::make_unique<napi_async_work__>();
  work->execute = execute; work->complete = complete; work->data = data;
  *out = work.get(); env->works.push_back(std::move(work)); ++env->workCreates;
  return napi_ok;
}
napi_status napi_queue_async_work(napi_env env, napi_async_work work) {
  if (env->failQueueWork) { env->failQueueWork = false; return napi_generic_failure; }
  Check(!work->queued && !work->deleted, "queue a new live work handle");
  work->queued = true;
  return napi_ok;
}
napi_status napi_delete_async_work(napi_env env, napi_async_work work) {
  Check(!work->deleted, "work handle deleted exactly once");
  work->deleted = true;
  ++env->workDeletes;
  return napi_ok;
}
} // extern "C"

class Fixture {
public:
  napi_env__ env;
  Fixture() {
    Check(engine.live == 0, "previous fixture released its engine owner");
    engine = EngineStub{};
    Check(RegisterTunEcho(&env, env.Value(napi_object)), "exports register");
  }
  ~Fixture() {
    Check(env.workCreates == env.workDeletes, "all allocated work handles deleted");
    for (const auto &work : env.works)
      Check(!work->queued || work->completed, "no queued work abandoned by fixture");
    engine.leaveUnreleased = false;
    for (const auto &hook : env.cleanup) hook.first(hook.second);
    Check(engine.live == 0, "cleanup hook releases the C++ owner");
  }
  napi_value Number(double number) {
    auto value = env.Value(napi_number); value->number = number; return value;
  }
  napi_value Marker() {
    auto value = env.Value(napi_string); value->text = kMarker; return value;
  }
  napi_value Call(const char *name, std::vector<napi_value> args) {
    const auto callback = env.exports.at(name);
    napi_callback_info__ info{std::move(args), callback.second};
    env.error.clear();
    return callback.first(&env, &info);
  }
  napi_value Start() { return Call("tunEchoStart", {Number(7), Marker()}); }
  napi_value Stop(napi_value id) { return Call("tunEchoStop", {id}); }
  napi_value Send() { return Call("tunEchoSend", {Marker()}); }
  void Complete(napi_status status = napi_ok) {
    auto found = std::find_if(env.works.begin(), env.works.end(), [](const auto &work) {
      return work->queued && !work->completed && !work->deleted;
    });
    Check(found != env.works.end(), "a pending work is available");
    auto *work = found->get();
    if (status == napi_ok) work->execute(&env, work->data);
    work->completed = true;
    work->complete(&env, status, work->data);
  }
  void RestartBlocked() {
    const auto starts = engine.starts;
    Check(Start() == nullptr && !env.error.empty(), "unconfirmed lifecycle blocks new Start");
    Check(engine.starts == starts, "blocked Start does not reach engine");
  }
  void DeliveryBlocked() {
    RestartBlocked();
    const auto count = env.promises.size();
    Check(Send() == nullptr && !env.error.empty(), "unknown delivery blocks Send");
    Check(env.promises.size() == count, "blocked Send creates no promise");
  }
};

static napi_deferred Promise(napi_value value) {
  Check(value && value->promise, "call returns a Promise");
  return value->promise;
}
static void Resolved(napi_deferred deferred) {
  Check(deferred->consumed && deferred->state == napi_deferred__::Resolved,
        "work resolves its own Promise once");
}

static void ResultAllocationFailure() {
  for (const auto failure : {napi_env__::Generic, napi_env__::Exception}) {
    Fixture f;
    auto id = f.Start();
    auto deferred = Promise(f.Stop(id));
    f.env.failResultText = failure;
    f.Complete();
    Check(deferred->state == napi_deferred__::Rejected && deferred->consumed,
          "result text failure rejects the Promise instead of abandoning it");
    Check(f.env.resolveCalls == 0 && f.env.rejectCalls == 1,
          "result allocation failure has exactly one rejection");
    Check(deferred->result && deferred->result->type ==
          (failure == napi_env__::Generic ? napi_undefined : napi_string),
          "fallback preserves pending exception or uses undefined");
    Check(f.Start() != nullptr, "confirmed release permits Start after delivered rejection");
  }
}

static void UnknownDelivery() {
  for (bool reject : {false, true}) {
    Fixture f;
    auto id = f.Start();
    auto deferred = Promise(f.Stop(id));
    if (reject) { f.env.failResultText = napi_env__::Generic; f.env.failReject = 1; }
    else f.env.failResolve = 1;
    f.Complete();
    Check(deferred->consumed && deferred->state == napi_deferred__::Pending,
          "non-ok settlement has an explicitly unknown Promise outcome");
    Check(f.env.resolveCalls + f.env.rejectCalls == 1, "failed settlement never reuses token");
    f.DeliveryBlocked();
    // A new stop token may still confirm cleanup, but cannot repair prior delivery.
    auto retry = Promise(f.Stop(id));
    Check(retry != deferred, "cleanup retry owns a new deferred token");
    f.Complete(); Resolved(retry); f.DeliveryBlocked();
  }
}

static void MissingFallbackValue() {
  Fixture f;
  auto deferred = Promise(f.Stop(f.Start()));
  f.env.failResultText = napi_env__::Generic;
  f.env.failUndefined = true;
  f.Complete();
  Check(!deferred->consumed && f.env.resolveCalls + f.env.rejectCalls == 0,
        "unavailable fallback value does not invoke settlement with invalid value");
  f.DeliveryBlocked();
}

static void ReleaseUnknown() {
  Fixture f;
  auto id = f.Start();
  engine.leaveUnreleased = true;
  auto deferred = Promise(f.Stop(id));
  f.Complete(); Resolved(deferred);
  Check(engine.releases == 0, "engine injection leaves ownership unconfirmed");
  Check(deferred->result->text.find("\"duplicateClosed\":false") != std::string::npos,
        "release uncertainty remains observable in result");
  f.RestartBlocked();
  auto retry = Promise(f.Stop(id));
  f.Complete(); Resolved(retry);
  f.RestartBlocked();
}

static void QueueFailureRetry() {
  Fixture f;
  auto id = f.Start();
  f.env.failQueueWork = true;
  auto failed = Promise(f.Stop(id));
  Check(failed->state == napi_deferred__::Rejected && f.env.rejectCalls == 1,
        "queue failure rejects its Promise exactly once");
  Check(engine.cancels == 1 && engine.releases == 0,
        "queue failure cancels reader without claiming release");
  Check(f.env.workCreates == 1 && f.env.workDeletes == 1,
        "queue failure deletes work before retry");
  f.RestartBlocked();
  auto retry = Promise(f.Stop(id));
  f.Complete(); Resolved(retry);
  Check(f.Start() != nullptr, "queue failure leaves stop retry available");
}

static void PreparationFailureRetry() {
  for (bool promiseFailure : {false, true}) {
    Fixture f;
    auto id = f.Start();
    if (promiseFailure) f.env.failPromise = true;
    else f.env.failCreateWork = true;
    Check(f.Stop(id) == nullptr && !f.env.error.empty(), "preparation failure is reported");
    Check(f.env.promises.empty() && f.env.workCreates == f.env.workDeletes,
          "preparation failure owns no deferred or leaked work");
    Check(engine.cancels == 1 && engine.releases == 0,
          "preparation failure still cancels the reader");
    f.RestartBlocked();
    auto retry = Promise(f.Stop(id));
    f.Complete(); Resolved(retry);
    Check(f.Start() != nullptr, "preparation failure can retry stop");
  }
}

static void QueueRejectionUnknown() {
  Fixture f;
  auto id = f.Start();
  f.env.failQueueWork = true;
  f.env.failReject = 1;
  auto deferred = Promise(f.Stop(id));
  Check(deferred->consumed && f.env.rejectCalls == 1, "queue rejection consumes token only once");
  f.DeliveryBlocked();
  auto retry = Promise(f.Stop(id));
  f.Complete(); Resolved(retry); f.DeliveryBlocked();
}

static void RepeatStopAndUnknownId() {
  Fixture f;
  auto id = f.Start();
  const auto before = engine.cancels;
  Check(f.Stop(f.Number(id->number + 1)) == nullptr, "unknown ID rejects stop");
  Check(f.Call("tunEchoSnapshot", {f.Number(id->number + 1)}) == nullptr,
        "unknown ID rejects snapshot");
  Check(engine.cancels == before && f.env.promises.empty(), "unknown ID has no engine side effect");
  auto first = Promise(f.Stop(id));
  Check(f.Stop(id) == nullptr, "pending duplicate stop rejects before allocating a token");
  Check(f.env.promises.size() == 1, "pending duplicate stop allocates no Promise");
  first->continuation = [&] {
    Check(f.Stop(id) == nullptr, "stop cannot reenter during Promise settlement");
    Check(f.env.promises.size() == 1, "reentrant stop allocates no deferred token");
    f.env.error.clear(); // Model a continuation catching the synchronous refusal.
  };
  f.Complete(); Resolved(first);
  auto repeat = Promise(f.Stop(id));
  Check(repeat != first, "repeat stop after settlement owns a distinct token");
  f.Complete(); Resolved(repeat);
  Check(engine.releases == 1, "repeated stop releases engine only once");
  auto next = f.Start();
  Check(next && next->number != id->number, "new start receives a distinct ID");
  Check(f.Stop(id) == nullptr, "previous session ID cannot stop its successor");
  Check(f.env.resolveCalls == 2 && f.env.rejectCalls == 0, "both valid stops settle exactly once");
}

static void ReentrantUnknownDelivery() {
  for (bool reject : {false, true}) {
    Fixture f;
    auto id = f.Start();
    auto deferred = Promise(f.Stop(id));
    if (reject) { f.env.failResultText = napi_env__::Generic; f.env.failReject = 1; }
    else f.env.failResolve = 1;
    f.env.continueBeforeFailure = true;
    deferred->continuation = [&] {
      f.DeliveryBlocked();
      Check(f.Stop(id) == nullptr, "unknown settlement continuation cannot reenter stop");
      f.env.error.clear();
    };
    f.Complete(); f.DeliveryBlocked();
    Check(f.env.resolveCalls + f.env.rejectCalls == 1,
          "synchronous failure continuation cannot cause token reuse");
  }
}

static void SenderFailureRetry() {
  Fixture f;
  f.env.failQueueWork = true;
  auto failed = Promise(f.Send());
  Check(failed->state == napi_deferred__::Rejected && engine.sends == 0,
        "unqueued sender does not send traffic");
  auto retry = Promise(f.Send());
  Check(f.Send() == nullptr, "only one sender can be pending");
  f.Complete(); Resolved(retry);
  Check(engine.sends == 1, "sender queue failure can retry once");
}

int main() {
  const std::pair<const char *, void (*)()> cases[] = {
    {"result allocation fallback", ResultAllocationFailure},
    {"consumed settlement failure", UnknownDelivery},
    {"missing fallback value", MissingFallbackValue},
    {"unconfirmed engine release", ReleaseUnknown},
    {"queue failure retry", QueueFailureRetry},
    {"work/promise preparation retry", PreparationFailureRetry},
    {"queue rejection delivery unknown", QueueRejectionUnknown},
    {"duplicate stop and unknown ID", RepeatStopAndUnknownId},
    {"synchronous unknown delivery gate", ReentrantUnknownDelivery},
    {"sender queue failure retry", SenderFailureRetry},
  };
  for (const auto &test : cases) {
    test.second();
    std::cout << "PASS: " << test.first << '\n';
  }
  std::cout << "PASS: 10 host NAPI fault cases (engine stub; no target/device claims)\n";
}
