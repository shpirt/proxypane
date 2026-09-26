#include "go_session.h"
#include <atomic>
#include <cmath>
#include <memory>
#include <mutex>
#include <new>
#include <sstream>
#include <thread>
#if PP_GO_PROBE_ENABLED
#include "libppgoprobe.h"
#endif
namespace {
#if PP_GO_PROBE_ENABLED
struct Session {
  std::mutex joinMutex;
  bool finalized = false, workDone = false, released = false,
       stopWorkPending = false, abandoned = false, settlementUnknown = false;
  napi_deferred pending = nullptr;
  uint32_t id;
  napi_threadsafe_function tsfn = nullptr;
  std::thread worker;
  std::atomic<bool> stopping{false}, joined{false};
  std::atomic<uint64_t> reverseCallbacks{0}, reverseErrors{0};
  uint32_t reverseSequence = 0;
  std::atomic<uint64_t> delivered{0}, dropped{0}, errors{0}, queueFull{0};
  uint64_t metrics[6] = {};
  explicit Session(uint32_t value) : id(value) {}
  ~Session() {
    if (worker.joinable())
      worker.join();
  }
};
std::atomic<uint64_t> nextSessionId{1};
std::atomic<bool> processBusy{false};
struct Owner {

  std::shared_ptr<Session> current;
};
struct Event {
  uint32_t sequence, checksum;
};
struct StopWork {
  std::shared_ptr<Session> session;
  napi_async_work work;
  napi_deferred deferred;
};
std::string Snapshot(const std::shared_ptr<Session> &s) {
  if (!s)
    return "{\"state\":\"idle\",\"sessionId\":0,\"activeWorkers\":0}";
  uint64_t m[6];
  for (int i = 0; i < 6; ++i)
    m[i] = s->joined ? s->metrics[i] : PpGoSessionMetric(s->id, i);
  std::ostringstream out;
  out << "{\"sessionId\":" << s->id << ",\"state\":\""
      << (s->released   ? "stopped"
          : s->stopping ? "stopping"
                        : "running")
      << "\",\"produced\":" << m[0] << ",\"delivered\":" << s->delivered
      << ",\"dropped\":" << s->dropped << ",\"callbackErrors\":" << s->errors
      << ",\"queueFull\":" << s->queueFull
      << ",\"allocatedBytes\":" << m[1] << ",\"heapAllocBytes\":" << m[2]
      << ",\"numGC\":" << m[3] << ",\"activeWorkers\":" << m[4]
      << ",\"totalAllocDeltaBytes\":" << m[5]
      << ",\"callbackQueueReleased\":" << (s->released ? "true" : "false")
      << ",\"reverseCallbacks\":" << s->reverseCallbacks
      << ",\"reverseErrors\":" << s->reverseErrors << "}";
  return out.str();
}
void Join(const std::shared_ptr<Session> &s) {
  std::lock_guard<std::mutex> lock(s->joinMutex);
  if (s->joined)
    return;
  PpGoSessionCancel(s->id);
  PpGoSessionJoin(s->id);
  if (s->worker.joinable())
    s->worker.join();
  for (int i = 0; i < 6; ++i)
    s->metrics[i] = PpGoSessionMetric(s->id, i);
  PpGoSessionRelease(s->id);
  s->joined = true;
}
void CallJs(napi_env env, napi_value callback, void *context, void *data) {
  std::unique_ptr<Event> event(static_cast<Event *>(data));
  auto s = *static_cast<std::shared_ptr<Session> *>(context);
  if (!env || !callback || s->stopping) {
    s->dropped++;
    return;
  }
  napi_value args[3], receiver, result;
  if (napi_get_undefined(env, &receiver) != napi_ok ||
      napi_create_uint32(env, s->id, &args[0]) != napi_ok ||
      napi_create_uint32(env, event->sequence, &args[1]) != napi_ok ||
      napi_create_uint32(env, event->checksum, &args[2]) != napi_ok) {
    s->errors++;
    s->dropped++;
    s->stopping = true;
    PpGoSessionCancel(s->id);
    return;
  }
  s->delivered++;
  if (napi_call_function(env, receiver, callback, 3, args, &result) !=
      napi_ok) {
    s->errors++;
    bool pending = false;
    napi_is_exception_pending(env, &pending);
    if (pending)
      napi_get_and_clear_last_exception(env, &result);
    s->stopping = true;
    PpGoSessionCancel(s->id);
  }
}
napi_value String(napi_env env, const std::string &value);
void FinishGate(const std::shared_ptr<Session> &s) {
  if (s->joined && s->finalized && (s->workDone || s->abandoned) &&
      !s->released) {
    s->released = true;
    processBusy = false;
  }
}
void ResolveStopped(napi_env env, const std::shared_ptr<Session> &s) {
  FinishGate(s);
  if (env && s->pending && s->workDone && s->finalized) {
    // ArkTS settlement runs microtasks synchronously. Transfer the one-shot
    // deferred before entering the runtime so reentrant stop cannot reuse it.
    const napi_deferred deferred = s->pending;
    s->pending = nullptr;
    const napi_value value = String(env, Snapshot(s));
    if (value) {
      if (napi_resolve_deferred(env, deferred, value) != napi_ok)
        s->settlementUnknown = true;
      return;
    }
    // No settlement API has consumed the deferred yet: allocation failure may
    // reject once. Never reuse it after resolve/reject, even on non-ok status.
    napi_value reason = nullptr;
    bool exception = false;
    if (napi_is_exception_pending(env, &exception) == napi_ok && exception) {
      napi_get_and_clear_last_exception(env, &reason);
    } else {
      napi_get_undefined(env, &reason);
    }
    if (!reason || napi_reject_deferred(env, deferred, reason) != napi_ok)
      s->settlementUnknown = true;
  }
}
void Finalize(napi_env env, void *data, void *) {
  auto context = static_cast<std::shared_ptr<Session> *>(data);
  auto s = *context;
  s->finalized = true;
  ResolveStopped(env, s);
  delete context;
}
void Cleanup(void *data) {
  auto owner = static_cast<Owner *>(data);
  if (owner->current && !owner->current->joined) {
    owner->current->stopping = true;
    Join(owner->current);
  }
  if (owner->current) {
    owner->current->abandoned = true;
    FinishGate(owner->current);
  }
  delete owner;
}
napi_value String(napi_env env, const std::string &value) {
  napi_value out = nullptr;
  if (napi_create_string_utf8(env, value.c_str(), value.size(), &out) != napi_ok)
    return nullptr;
  return out;
}
Owner *Read(napi_env env, napi_callback_info info, size_t &argc,
            napi_value *args) {
  void *data = nullptr;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, &data) != napi_ok) {
    napi_throw_error(env, "GO_ARGUMENT_READ", "Cannot read session arguments");
    return nullptr;
  }
  return static_cast<Owner *>(data);
}
int32_t ReverseObserve(uintptr_t context, uint32_t id, uint32_t sequence,
                       uint32_t checksum) {
  auto s = reinterpret_cast<Session *>(context);
  if (s->stopping)
    return -1;
  uint32_t expected = 0;
  for (uint32_t i = 0; i < 32768; ++i)
    expected += ((i + sequence) % 256) * (i % 251 + 1);
  if (id != s->id || sequence != s->reverseSequence + 1 ||
      checksum != expected) {
    s->reverseErrors++;
    return -1;
  }
  s->reverseSequence = sequence;
  s->reverseCallbacks++;
  return 0;
}
napi_value Start(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  auto owner = Read(env, info, argc, args);
  if (!owner)
    return nullptr;
  napi_valuetype type;
  if (argc != 1 || napi_typeof(env, args[0], &type) != napi_ok ||
      type != napi_function) {
    napi_throw_type_error(env, "GO_SESSION_CALLBACK",
                          "Exactly one callback is required");
    return nullptr;
  }
  if (owner->current && (!owner->current->released || owner->current->pending ||
                         owner->current->settlementUnknown)) {
    napi_throw_error(env, "GO_SESSION_BUSY",
                     "Previous session has not stopped");
    return nullptr;
  }
  const uint64_t next = nextSessionId.fetch_add(1);
  if (next > UINT32_MAX) {
    napi_throw_error(env, "GO_SESSION_IDS", "Session identifiers exhausted");
    return nullptr;
  }
  // Prepare the return value before acquiring any session resource. A failed
  // value allocation must not leave an inaccessible running session.
  napi_value id = nullptr;
  if (napi_create_uint32(env, static_cast<uint32_t>(next), &id) != napi_ok) {
    napi_throw_error(env, "GO_SESSION_ID_VALUE", "Cannot create session ID value");
    return nullptr;
  }
  napi_value name = String(env, "GoSessionProbe");
  if (!name) {
    napi_throw_error(env, "GO_SESSION_NAME", "Cannot create callback queue name");
    return nullptr;
  }
  bool idle = false;
  if (!processBusy.compare_exchange_strong(idle, true)) {
    napi_throw_error(env, "GO_SESSION_BUSY",
                     "Previous session has not stopped");
    return nullptr;
  }
  std::shared_ptr<Session> s;
  try {
    s = std::make_shared<Session>(static_cast<uint32_t>(next));
  } catch (const std::bad_alloc &) {
    processBusy = false;
    napi_throw_error(env, "GO_SESSION_MEMORY", "Cannot allocate session");
    return nullptr;
  }
  auto context = new (std::nothrow) std::shared_ptr<Session>(s);
  if (!context) {
    processBusy = false;
    napi_throw_error(env, "GO_SESSION_MEMORY", "Cannot allocate callback context");
    return nullptr;
  }
  if (napi_create_threadsafe_function(env, args[0], nullptr, name, 8, 1,
                                      context, Finalize, context, CallJs,
                                      &s->tsfn) != napi_ok) {
    delete context;
    processBusy = false;
    napi_throw_error(env, "GO_SESSION_TSFN", "Cannot create callback queue");
    return nullptr;
  }
  if (PpGoSessionStartObserved(s->id,
                               reinterpret_cast<uintptr_t>(&ReverseObserve),
                               reinterpret_cast<uintptr_t>(s.get())) != 0) {
    s->joined = true;
    s->abandoned = true;
    napi_release_threadsafe_function(s->tsfn, napi_tsfn_abort);
    napi_throw_error(env, "GO_SESSION_START", "Go session start rejected");
    return nullptr;
  }
  try {
    s->worker = std::thread([s]() {
      uint32_t sequence, checksum;
      bool queueClosing = false;
      while (PpGoSessionNext(s->id, &sequence, &checksum) == 1) {
        if (s->stopping) {
          s->dropped++;
          continue;
        }
        auto event = new (std::nothrow) Event{sequence, checksum};
        const auto status = event ? napi_call_threadsafe_function(
                                        s->tsfn, event, napi_tsfn_nonblocking)
                                  : napi_generic_failure;
        if (status != napi_ok) {
          delete event;
          s->dropped++;
          if (status == napi_queue_full) {
            s->queueFull++;
          } else {
            queueClosing = status == napi_closing;
            s->errors++;
            s->stopping = true;
            PpGoSessionCancel(s->id);
          }
        }
      }
      // Once the runtime reports closing, this thread must make no further
      // calls using that TSFN, including release. Environment teardown itself
      // still needs separate platform verification.
      if (!queueClosing)
        napi_release_threadsafe_function(s->tsfn, napi_tsfn_release);
    });
  } catch (...) {
    s->stopping = true;
    Join(s);
    s->abandoned = true;
    napi_release_threadsafe_function(s->tsfn, napi_tsfn_abort);
    napi_throw_error(env, "GO_SESSION_THREAD", "Cannot create consumer thread");
    return nullptr;
  }
  owner->current = s;
  return id;
}
void ExecuteStop(napi_env, void *data) {
  Join(static_cast<StopWork *>(data)->session);
}
void CompleteStop(napi_env env, napi_status status, void *data) {
  std::unique_ptr<StopWork> work(static_cast<StopWork *>(data));
  if (status == napi_ok) {
    work->session->workDone = true;
    ResolveStopped(env, work->session);
  } else {
    // Rejection may synchronously retry stop. Retire this work's state before
    // entering the runtime, without overwriting a reentrant retry afterwards.
    work->session->pending = nullptr;
    work->session->stopWorkPending = false;
    PpGoSessionCancel(work->session->id);
    napi_reject_deferred(
        env, work->deferred,
        String(env, "Stop worker cancelled; cleanup unconfirmed"));
  }
  napi_delete_async_work(env, work->work);
}
napi_value Stop(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  auto owner = Read(env, info, argc, args);
  if (!owner)
    return nullptr;
  double id = 0;
  napi_valuetype type;
  if (argc != 1 || napi_typeof(env, args[0], &type) != napi_ok ||
      type != napi_number ||
      napi_get_value_double(env, args[0], &id) != napi_ok ||
      !std::isfinite(id) || id < 1 || id > 4294967295.0 ||
      std::floor(id) != id) {
    napi_throw_range_error(env, "GO_SESSION_ID",
                           "Expected a positive uint32 session ID");
    return nullptr;
  }
  auto s = owner->current;
  if (!s || s->id != static_cast<uint32_t>(id)) {
    napi_throw_error(env, "GO_SESSION_STALE", "Unknown or stale session ID");
    return nullptr;
  }
  if (s->stopWorkPending && !s->released) {
    napi_throw_error(env, "GO_SESSION_STOPPING", "Stop is already pending");
    return nullptr;
  }
  if (s->settlementUnknown) {
    napi_throw_error(env, "GO_SESSION_SETTLEMENT", "Previous stop result is unconfirmed");
    return nullptr;
  }
  // Even if allocating the Promise/work item fails, stop new delivery and
  // cancel production. The owner retains the session so stop can be retried.
  if (!s->released) {
    s->stopping = true;
    PpGoSessionCancel(s->id);
  }
  napi_value promise;
  napi_deferred deferred;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) {
    napi_throw_error(env, "GO_SESSION_PROMISE", "Cannot create stop promise");
    return nullptr;
  }
  if (s->released) {
    s->pending = deferred;
    ResolveStopped(env, s);
    return promise;
  }
  auto work = new (std::nothrow) StopWork{s, nullptr, deferred};
  if (!work) {
    napi_reject_deferred(env, deferred, String(env, "Cannot allocate stop work"));
    return promise;
  }
  auto name = String(env, "GoSessionStop");
  if (!name || napi_create_async_work(env, nullptr, name, ExecuteStop, CompleteStop,
                             work, &work->work) != napi_ok) {
    delete work;
    napi_reject_deferred(env, deferred, String(env, "Cannot create stop work"));
    return promise;
  }
  s->stopWorkPending = true;
  s->pending = deferred;
  if (napi_queue_async_work(env, work->work) != napi_ok) {
    s->stopWorkPending = false;
    s->pending = nullptr;
    PpGoSessionCancel(s->id);
    napi_delete_async_work(env, work->work);
    delete work;
    napi_reject_deferred(env, deferred, String(env, "Cannot queue stop work"));
  }
  return promise;
}
napi_value GetSnapshot(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  auto owner = Read(env, info, argc, args);
  if (!owner)
    return nullptr;
  if (argc) {
    napi_throw_type_error(env, "GO_SESSION_ARGUMENTS",
                          "snapshot accepts no arguments");
    return nullptr;
  }
  return String(env, Snapshot(owner->current));
}
#else
napi_value Disabled(napi_env env, napi_callback_info) {
  napi_throw_error(env, "GO_PROBE_DISABLED",
                   "Go probe is not enabled in this build");
  return nullptr;
}
#endif
} // namespace
bool RegisterGoSession(napi_env env, napi_value exports) {
#if PP_GO_PROBE_ENABLED
  auto owner = new Owner;
  if (napi_add_env_cleanup_hook(env, Cleanup, owner) != napi_ok) {
    delete owner;
    return false;
  }
  napi_property_descriptor properties[] = {
      {"goSessionStart", nullptr, Start, nullptr, nullptr, nullptr,
       napi_default, owner},
      {"goSessionStop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default,
       owner},
      {"goSessionSnapshot", nullptr, GetSnapshot, nullptr, nullptr, nullptr,
       napi_default, owner}};
#else
  napi_property_descriptor properties[] = {
      {"goSessionStart", nullptr, Disabled, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"goSessionStop", nullptr, Disabled, nullptr, nullptr, nullptr,
       napi_default, nullptr},
      {"goSessionSnapshot", nullptr, Disabled, nullptr, nullptr, nullptr,
       napi_default, nullptr}};
#endif
  return napi_define_properties(env, exports, 3, properties) == napi_ok;
}
