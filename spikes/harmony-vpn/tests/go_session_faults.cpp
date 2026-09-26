// Host-only fault harness for the real go_session.cpp. These SDK-compatible stubs
// model only the calls below, never HarmonyOS teardown or TSFN reference internals.
#include "napi/native_api.h"
#include "libppgoprobe.h"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <deque>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

bool RegisterGoSession(napi_env, napi_value);
static void Check(bool condition, const char *message) {
  if (!condition) {
    std::cerr << "FAIL: " << message << '\n';
    std::exit(1);
  }
}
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
  bool queued = false, deleted = false;
};
struct napi_threadsafe_function__ {
  napi_env env;
  napi_value callback;
  void *finalizeData;
  napi_finalize finalize;
  void *context;
  napi_threadsafe_function_call_js call;
  std::mutex mutex;
  std::deque<void *> queue;
  size_t capacity, refs;
  bool aborted = false, finalized = false, runtimeClosing = false;
};
struct napi_env__ {
  std::vector<std::unique_ptr<napi_value__>> values;
  std::vector<std::unique_ptr<napi_deferred__>> promises;
  std::vector<std::unique_ptr<napi_threadsafe_function__>> tsfns;
  std::vector<std::unique_ptr<napi_async_work__>> works;
  std::map<std::string, std::pair<napi_callback, void *>> exports;
  std::vector<std::pair<void (*)(void *), void *>> cleanup;
  bool failId = false, failTsfn = false, failCreateWork = false, failQueueWork = false;
  bool failPromise = false, failSnapshot = false;
  unsigned failResolve = 0, failReject = 0;
  std::atomic<bool> failNextCallClosing{false};
  std::string error;
  size_t callbacks = 0, lastSequence = 0, workCreates = 0, workDeletes = 0;
  size_t tsfnCreates = 0, tsfnFinalizes = 0;
  size_t resolveCalls = 0, rejectCalls = 0;
  napi_value Value(napi_valuetype type) {
    values.push_back(std::make_unique<napi_value__>());
    values.back()->type = type;
    return values.back().get();
  }
};
struct GoStub {
  std::mutex mutex;
  std::condition_variable ready;
  std::deque<uint32_t> events;
  uint32_t id = 0;
  bool cancelled = false, joined = false;
  uint64_t produced = 0;
  std::atomic<size_t> starts{0}, cancels{0}, joins{0}, releases{0}, nextCalls{0};
} go;

extern "C" {
napi_status napi_define_properties(napi_env e, napi_value, size_t count,
                                   const napi_property_descriptor *properties) {
  for (size_t i = 0; i < count; ++i)
    e->exports[properties[i].utf8name] = {properties[i].method, properties[i].data};
  return napi_ok;
}
napi_status napi_add_env_cleanup_hook(napi_env e, void (*hook)(void *), void *data) {
  e->cleanup.emplace_back(hook, data);
  return napi_ok;
}
napi_status napi_get_cb_info(napi_env, napi_callback_info info, size_t *argc,
                            napi_value *args, napi_value *, void **data) {
  const size_t copied = std::min(*argc, info->args.size());
  for (size_t i = 0; i < copied; ++i) args[i] = info->args[i];
  *argc = copied;
  if (data) *data = info->data;
  return napi_ok;
}
napi_status napi_typeof(napi_env, napi_value value, napi_valuetype *type) {
  *type = value->type;
  return napi_ok;
}
napi_status napi_get_value_double(napi_env, napi_value value, double *out) {
  *out = value->number;
  return napi_ok;
}
napi_status napi_create_uint32(napi_env e, uint32_t n, napi_value *out) {
  if (e->failId) { e->failId = false; return napi_generic_failure; }
  *out = e->Value(napi_number); (*out)->number = n; return napi_ok;
}
napi_status napi_create_string_utf8(napi_env e, const char *s, size_t n, napi_value *out) {
  const std::string text = n == NAPI_AUTO_LENGTH ? std::string(s) : std::string(s, n);
  if (e->failSnapshot && text.find("{\"sessionId\":") == 0) {
    e->failSnapshot=false; *out=nullptr;
    e->error="Injected snapshot allocation failure";
    return napi_pending_exception;
  }
  *out = e->Value(napi_string);
  (*out)->text = text;
  return napi_ok;
}
napi_status napi_get_undefined(napi_env e, napi_value *out) {
  *out = e->Value(napi_undefined); return napi_ok;
}
napi_status napi_throw_error(napi_env e, const char *, const char *message) {
  e->error = message; return napi_ok;
}
napi_status napi_throw_type_error(napi_env e, const char *code, const char *message) {
  return napi_throw_error(e, code, message);
}
napi_status napi_throw_range_error(napi_env e, const char *code, const char *message) {
  return napi_throw_error(e, code, message);
}
napi_status napi_is_exception_pending(napi_env e, bool *pending) {
  *pending = !e->error.empty(); return napi_ok;
}
napi_status napi_get_and_clear_last_exception(napi_env e, napi_value *out) {
  napi_create_string_utf8(e, e->error.c_str(), e->error.size(), out);
  e->error.clear(); return napi_ok;
}
napi_status napi_call_function(napi_env e, napi_value, napi_value, size_t argc,
                              const napi_value *args, napi_value *out) {
  Check(argc == 3, "callback receives three arguments");
  Check(args[1]->number > e->lastSequence, "delivered sequences increase");
  e->lastSequence = static_cast<size_t>(args[1]->number); ++e->callbacks;
  return napi_get_undefined(e, out);
}
napi_status napi_create_threadsafe_function(napi_env e, napi_value cb, napi_value,
    napi_value, size_t capacity, size_t refs, void *finalizeData,
    napi_finalize finalize, void *context, napi_threadsafe_function_call_js call,
    napi_threadsafe_function *out) {
  if (e->failTsfn) { e->failTsfn = false; return napi_generic_failure; }
  auto f = std::make_unique<napi_threadsafe_function__>();
  f->env=e; f->callback=cb; f->finalizeData=finalizeData; f->finalize=finalize;
  f->context=context; f->call=call; f->capacity=capacity; f->refs=refs;
  *out=f.get(); e->tsfns.push_back(std::move(f)); ++e->tsfnCreates;
  return napi_ok;
}
napi_status napi_call_threadsafe_function(napi_threadsafe_function f, void *data,
                                         napi_threadsafe_function_call_mode mode) {
  Check(mode == napi_tsfn_nonblocking, "producer must not block JS cleanup");
  std::lock_guard<std::mutex> lock(f->mutex);
  Check(!f->finalized && f->refs > 0, "enqueue uses a live owned TSFN");
  Check(!f->runtimeClosing, "closing TSFN is never called again");
  if (f->env->failNextCallClosing.exchange(false)) {
    // Model the public contract: no message was enqueued and the handle must
    // no longer be used. Do not model or assert an automatic reference decrement.
    f->runtimeClosing=true;
    return napi_closing;
  }
  if (f->capacity && f->queue.size() == f->capacity) return napi_queue_full;
  f->queue.push_back(data); return napi_ok;
}
napi_status napi_release_threadsafe_function(napi_threadsafe_function f,
                                            napi_threadsafe_function_release_mode mode) {
  std::lock_guard<std::mutex> lock(f->mutex);
  Check(!f->runtimeClosing, "closing TSFN is never released again");
  Check(!f->finalized && f->refs > 0, "TSFN reference released exactly once");
  --f->refs; f->aborted = mode == napi_tsfn_abort; return napi_ok;
}
napi_status napi_create_promise(napi_env e, napi_deferred *deferred, napi_value *promise) {
  if (e->failPromise) { e->failPromise=false; return napi_generic_failure; }
  e->promises.push_back(std::make_unique<napi_deferred__>());
  *deferred=e->promises.back().get(); *promise=e->Value(napi_object);
  (*promise)->promise=*deferred; return napi_ok;
}
napi_status napi_resolve_deferred(napi_env e, napi_deferred d, napi_value value) {
  Check(!d->consumed, "deferred token is never reused after a settlement call");
  Check(d->state == napi_deferred__::Pending, "promise resolves once");
  if (!value) return napi_invalid_arg;
  // A non-ok result does not establish that the SDK left this token reusable.
  // Model a consumed token even when the Promise outcome remains unknown.
  d->consumed=true; ++e->resolveCalls;
  if (e->failResolve > 0) { --e->failResolve; return napi_generic_failure; }
  d->state=napi_deferred__::Resolved; d->result=value;
  // HarmonyOS explicitly executes microtasks when Node-API settles a Promise.
  // A continuation may reenter the exported stop before this API returns.
  if (d->continuation) d->continuation();
  return napi_ok;
}
napi_status napi_reject_deferred(napi_env e, napi_deferred d, napi_value value) {
  Check(!d->consumed, "deferred token is never reused after a settlement call");
  Check(d->state == napi_deferred__::Pending, "promise rejects once");
  if (!value) return napi_invalid_arg;
  d->consumed=true; ++e->rejectCalls;
  if (e->failReject > 0) { --e->failReject; return napi_generic_failure; }
  d->state=napi_deferred__::Rejected; d->result=value;
  if (d->continuation) d->continuation();
  return napi_ok;
}
napi_status napi_create_async_work(napi_env e, napi_value, napi_value,
    napi_async_execute_callback execute, napi_async_complete_callback complete,
    void *data, napi_async_work *out) {
  if (e->failCreateWork) { e->failCreateWork=false; return napi_generic_failure; }
  auto work=std::make_unique<napi_async_work__>();
  work->execute=execute; work->complete=complete; work->data=data;
  *out=work.get(); e->works.push_back(std::move(work)); ++e->workCreates;
  return napi_ok;
}
napi_status napi_queue_async_work(napi_env e, napi_async_work work) {
  if (e->failQueueWork) { e->failQueueWork=false; return napi_generic_failure; }
  Check(!work->queued && !work->deleted, "queue a new stop work");
  work->queued=true; return napi_ok;
}
napi_status napi_delete_async_work(napi_env e, napi_async_work work) {
  Check(!work->deleted, "stop work deleted exactly once");
  work->deleted=true; ++e->workDeletes; return napi_ok;
}
int32_t PpGoSessionStartObserved(uint32_t id, uintptr_t observer, uintptr_t context) {
  std::lock_guard<std::mutex> lock(go.mutex);
  Check(go.id == 0 && observer && context, "start has no unreleased Go session");
  go.id=id; go.cancelled=false; go.joined=false; go.produced=0; ++go.starts;
  return 0;
}
int32_t PpGoSessionNext(uint32_t id, uint32_t *sequence, uint32_t *checksum) {
  std::unique_lock<std::mutex> lock(go.mutex); ++go.nextCalls;
  Check(id == go.id, "consumer uses active Go session");
  go.ready.wait(lock, [] { return go.cancelled || !go.events.empty(); });
  if (go.events.empty()) return 0;
  *sequence=go.events.front(); go.events.pop_front(); *checksum=0; return 1;
}
void PpGoSessionCancel(uint32_t id) {
  std::lock_guard<std::mutex> lock(go.mutex);
  Check(id == go.id, "cancel uses active Go session");
  go.cancelled=true; ++go.cancels; go.ready.notify_all();
}
void PpGoSessionJoin(uint32_t id) {
  std::lock_guard<std::mutex> lock(go.mutex);
  Check(id == go.id && go.cancelled, "join follows cancellation");
  go.joined=true; ++go.joins;
}
uint64_t PpGoSessionMetric(uint32_t id, int32_t metric) {
  std::lock_guard<std::mutex> lock(go.mutex);
  Check(id == go.id, "metrics sampled before release");
  return metric == 0 ? go.produced : metric == 4 ? !go.joined : 0;
}
void PpGoSessionRelease(uint32_t id) {
  std::lock_guard<std::mutex> lock(go.mutex);
  Check(id == go.id && go.joined && go.events.empty(), "release after joined drain");
  go.id=0; ++go.releases;
}
} // extern "C"

static napi_value Invoke(napi_env e, const char *name, std::vector<napi_value> args={}) {
  e->error.clear(); auto method=e->exports.at(name);
  napi_callback_info__ info{std::move(args), method.second};
  return method.first(e, &info);
}
static napi_value Start(napi_env e) {
  e->lastSequence=0;
  return Invoke(e, "goSessionStart", {e->Value(napi_function)});
}
static void Pump(napi_env e) {
  for (auto &stored : e->tsfns) {
    auto f=stored.get();
    for (;;) {
      void *data=nullptr; bool finalize=false;
      {
        std::lock_guard<std::mutex> lock(f->mutex);
        if (f->finalized) break;
        if (!f->queue.empty()) { data=f->queue.front(); f->queue.pop_front(); }
        // The fake runtime deliberately supplies finalization after closing.
        // This scheduling is a harness input, not an OHOS environment-exit fact.
        else if (f->refs == 0 || f->runtimeClosing) { f->finalized=true; finalize=true; }
        else break;
      }
      if (finalize) {
        ++e->tsfnFinalizes; f->finalize(e, f->finalizeData, nullptr); break;
      }
      f->call(f->aborted ? nullptr : e, f->callback, f->context, data);
    }
  }
}
static void Emit(uint32_t sequence) {
  {
    std::lock_guard<std::mutex> lock(go.mutex);
    Check(go.id != 0 && !go.cancelled, "emit into active uncancelled Go session");
    go.events.push_back(sequence); ++go.produced; go.ready.notify_all();
  }
}
static void EmitAndWait(napi_env e, uint32_t sequence) {
  Emit(sequence);
  auto f=e->tsfns.back().get();
  const auto deadline=std::chrono::steady_clock::now()+std::chrono::seconds(2);
  while (std::chrono::steady_clock::now() < deadline) {
    { std::lock_guard<std::mutex> lock(f->mutex); if (!f->queue.empty()) return; }
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  Check(false, "consumer should enqueue within bounded host wait");
}
static void WaitClosing(napi_env e) {
  auto f=e->tsfns.back().get();
  const auto deadline=std::chrono::steady_clock::now()+std::chrono::seconds(2);
  while (std::chrono::steady_clock::now() < deadline) {
    bool closed, cancelled;
    { std::lock_guard<std::mutex> lock(f->mutex); closed=f->runtimeClosing; }
    { std::lock_guard<std::mutex> lock(go.mutex); cancelled=go.cancelled; }
    if (closed && cancelled) return;
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  Check(false, "closing cancels the Go producer");
}
static void Finish(napi_env e, napi_value id, bool finalizeFirst) {
  auto promise=Invoke(e, "goSessionStop", {id});
  Check(promise && promise->promise && e->error.empty(), "stop returns a promise");
  auto d=promise->promise; auto work=e->works.back().get();
  Check(work->queued, "stop work queued");
  work->execute(nullptr, work->data);
  if (finalizeFirst) Pump(e);
  Check(d->state == napi_deferred__::Pending, "stop waits for completion and finalize");
  // An earlier failed stop may already have let the mock runtime finalize the
  // cancelled consumer. That is a valid first gate, not premature settlement.
  const bool finalizedBeforeComplete=e->tsfns.back()->finalized;
  work->complete(e, napi_ok, work->data);
  if (!finalizeFirst) {
    if (!finalizedBeforeComplete)
      Check(d->state == napi_deferred__::Pending, "completion alone does not settle stop");
    Pump(e);
  }
  Check(d->state == napi_deferred__::Resolved, "stop settles after both gates");
  Check(d->result->text.find("\"activeWorkers\":0") != std::string::npos,
        "stopped snapshot has no active Go worker");
  Check(d->result->text.find("\"callbackQueueReleased\":true") != std::string::npos,
        "stopped snapshot confirms actual mock TSFN finalize");
}
static void Close(napi_env e, bool allowConsumedUnknown=false) {
  Check(go.id == 0 && go.starts == go.releases && go.starts == go.joins,
        "every actually started Go session joined and released");
  Check(e->workCreates == e->workDeletes, "all created stop work deleted");
  Check(e->tsfnCreates == e->tsfnFinalizes, "all created TSFN finalized");
  for (auto &p : e->promises)
    Check(p->state != napi_deferred__::Pending || (allowConsumedUnknown && p->consumed),
          "only an explicitly unknown consumed settlement may remain pending");
  // Only already-stopped owners are cleaned here; this is not an env-exit test.
  for (auto &hook : e->cleanup) hook.first(hook.second);
}
static void CompleteCurrentWork(napi_env e) {
  auto work=e->works.back().get();
  Check(work->queued && !work->deleted, "complete the current queued stop work");
  work->execute(nullptr,work->data);
  work->complete(e,napi_ok,work->data);
  Pump(e);
}
int main() {
  {
    napi_env__ e;
    Check(RegisterGoSession(&e, e.Value(napi_object)), "register exports");
    e.failId=true; const auto starts=go.starts.load(), nextCalls=go.nextCalls.load();
    Check(Start(&e) == nullptr && !e.error.empty(), "ID failure throws without return value");
    Check(go.starts == starts && go.nextCalls == nextCalls && e.tsfnCreates == 0,
          "ID failure starts no Go session, consumer or TSFN");
    auto id=Start(&e); Check(id && e.error.empty(), "ID failure permits next start");
    Finish(&e,id,false); Close(&e);
    std::cout << "PASS: ID allocation failure is side-effect free and recoverable\n";
  }
  {
    napi_env__ e;
    Check(RegisterGoSession(&e, e.Value(napi_object)), "register exports");
    e.failTsfn=true; const auto starts=go.starts.load();
    Check(Start(&e) == nullptr && !e.error.empty(), "TSFN creation failure throws");
    Check(go.starts == starts && e.tsfnCreates == 0, "failed TSFN starts no Go session");
    auto id=Start(&e); Check(id && e.error.empty(), "TSFN failure releases busy gate");
    Finish(&e,id,true); Close(&e);
    std::cout << "PASS: TSFN creation failure restores process admission\n";
  }
  for (bool queueFailure : {false,true}) {
    napi_env__ e;
    Check(RegisterGoSession(&e,e.Value(napi_object)), "register exports");
    auto id=Start(&e); Check(id && e.error.empty(), "start before stop fault");
    EmitAndWait(&e,1); Pump(&e); Check(e.callbacks == 1, "real C++ CallJs reached stub JS");
    EmitAndWait(&e,2); // A callback is already queued when stop setup fails.
    e.failCreateWork=!queueFailure; e.failQueueWork=queueFailure;
    auto rejected=Invoke(&e,"goSessionStop",{id});
    Check(rejected && rejected->promise->state == napi_deferred__::Rejected,
          "stop setup failure rejects its promise");
    { std::lock_guard<std::mutex> lock(go.mutex); Check(go.cancelled,"failed stop still cancels producer"); }
    Pump(&e); Check(e.callbacks == 1, "failed stop suppresses the already queued callback");
    Check(Start(&e) == nullptr && !e.error.empty(), "new start blocked until cleanup retry");
    Finish(&e,id,queueFailure);
    auto restarted=Start(&e); Check(restarted && e.error.empty(), "successful retry permits next session");
    Finish(&e,restarted,!queueFailure); Close(&e);
    std::cout << "PASS: stop " << (queueFailure ? "queue" : "creation")
              << " failure cancels, suppresses delivery, rejects restart and retries cleanly\n";
  }
  {
    napi_env__ e;
    Check(RegisterGoSession(&e,e.Value(napi_object)), "register exports");
    auto id=Start(&e); Check(id && e.error.empty(), "start before closing fault");
    EmitAndWait(&e,1); Pump(&e); Check(e.callbacks == 1, "deliver before closing");
    e.failNextCallClosing=true;
    {
      std::lock_guard<std::mutex> lock(go.mutex);
      // Leave actual backlog for the real consumer to drain after closing.
      for (uint32_t seq : {2u,3u,4u}) { go.events.push_back(seq); ++go.produced; }
      go.ready.notify_all();
    }
    WaitClosing(&e);
    // Finish joins the real C++ consumer. Any further call/release is rejected
    // by the stub; it then explicitly supplies runtime finalization.
    Finish(&e,id,false);
    Check(e.callbacks == 1, "closing event never reaches JS");
    auto restarted=Start(&e); Check(restarted && e.error.empty(), "restart after supplied closing finalization");
    Finish(&e,restarted,true); Close(&e);
    std::cout << "PASS: closing cancels and drains without another TSFN call/release\n";
  }
  {
    napi_env__ e;
    Check(RegisterGoSession(&e,e.Value(napi_object)), "register exports");
    auto id=Start(&e); Check(id && e.error.empty(), "start before Promise creation failure");
    EmitAndWait(&e,1); Pump(&e); EmitAndWait(&e,2);
    e.failPromise=true;
    Check(Invoke(&e,"goSessionStop",{id}) == nullptr && !e.error.empty(),
          "Promise creation failure explicitly throws");
    Check(e.promises.empty() && e.workCreates == 0, "failed Promise creates no deferred or work");
    { std::lock_guard<std::mutex> lock(go.mutex); Check(go.cancelled,"Promise failure still cancels producer"); }
    Pump(&e); Check(e.callbacks == 1, "Promise failure suppresses queued callback");
    Check(Start(&e) == nullptr && !e.error.empty(), "Promise failure retains cleanup ownership");
    Finish(&e,id,false); Close(&e);
    std::cout << "PASS: Promise creation failure throws, cancels and allows stop retry\n";
  }
  for (bool alreadyReleased : {false,true}) {
    napi_env__ e;
    Check(RegisterGoSession(&e,e.Value(napi_object)), "register exports");
    auto id=Start(&e); Check(id && e.error.empty(), "start before snapshot allocation failure");
    if (alreadyReleased) Finish(&e,id,false);
    const auto workCount=e.workCreates;
    e.failSnapshot=true;
    auto result=Invoke(&e,"goSessionStop",{id});
    Check(result && result->promise, "stop returns a Promise before snapshot creation");
    if (!alreadyReleased) CompleteCurrentWork(&e);
    else Check(e.workCreates == workCount, "released duplicate stop allocates no new work");
    Check(result->promise->state == napi_deferred__::Rejected,
          "snapshot allocation failure rejects rather than loses deferred");
    Check(result->promise->result && result->promise->result->text == "Injected snapshot allocation failure",
          "snapshot rejection preserves the original pending exception");
    Check(e.error.empty(), "snapshot exception consumed into rejection");
    auto retry=Invoke(&e,"goSessionStop",{id});
    Check(retry && retry->promise->state == napi_deferred__::Resolved, "duplicate stop recovers after snapshot failure");
    auto restarted=Start(&e); Check(restarted && e.error.empty(), "restart after settled snapshot rejection");
    Finish(&e,restarted,true); Close(&e);
    std::cout << "PASS: " << (alreadyReleased ? "duplicate" : "first")
              << " stop snapshot failure rejects with original exception and recovers\n";
  }
  {
    napi_env__ e;
    Check(RegisterGoSession(&e,e.Value(napi_object)), "register exports");
    auto id=Start(&e); Check(id && e.error.empty(), "start before synchronous settlement continuation");
    auto original=Invoke(&e,"goSessionStop",{id});
    napi_value duplicate=nullptr;
    original->promise->continuation=[&] {
      duplicate=Invoke(&e,"goSessionStop",{id});
      Check(duplicate && duplicate->promise->state == napi_deferred__::Resolved && e.error.empty(),
            "synchronous await continuation can repeat stop using a new token");
    };
    CompleteCurrentWork(&e);
    Check(original->promise->state == napi_deferred__::Resolved && duplicate &&
          original->promise->result->text == duplicate->promise->result->text,
          "reentrant duplicate returns the same completed snapshot");
    Check(e.resolveCalls == 2 && e.rejectCalls == 0, "each reentrant Promise consumes one distinct token");
    auto restarted=Start(&e); Check(restarted && e.error.empty(), "restart after synchronous settlement reentry");
    Finish(&e,restarted,true); Close(&e);
    std::cout << "PASS: synchronous settlement continuation repeats stop without token reuse\n";
  }
  {
    napi_env__ e;
    Check(RegisterGoSession(&e,e.Value(napi_object)), "register exports");
    auto id=Start(&e); Check(id && e.error.empty(), "start before cancelled stop completion");
    auto original=Invoke(&e,"goSessionStop",{id});
    auto cancelled=e.works.back().get();
    const auto joins=go.joins.load(), releases=go.releases.load();
    napi_value retry=nullptr;
    original->promise->continuation=[&] {
      retry=Invoke(&e,"goSessionStop",{id});
      Check(retry && retry->promise->state == napi_deferred__::Pending && e.error.empty(),
            "synchronous rejection continuation can queue cleanup retry");
    };
    // Inject cancellation before execute; this does not model environment exit.
    cancelled->complete(&e,napi_cancelled,cancelled->data);
    Check(original->promise->state == napi_deferred__::Rejected && cancelled->deleted &&
          retry && retry->promise != original->promise && e.works.size() == 2,
          "cancelled stop rejects once and preserves distinct reentrant retry");
    Check(go.joins == joins && go.releases == releases,
          "cancelled completion does not claim worker cleanup");
    Check(Start(&e) == nullptr && !e.error.empty(), "restart waits for cleanup retry");
    CompleteCurrentWork(&e);
    Check(retry->promise->state == napi_deferred__::Resolved &&
          go.joins == joins+1 && go.releases == releases+1,
          "reentrant retry joins and releases the cancelled session once");
    Check(e.rejectCalls == 1 && e.resolveCalls == 1,
          "cancelled original and successful retry each settle once");
    auto restarted=Start(&e); Check(restarted && e.error.empty(), "restart after rejected stop retry");
    Finish(&e,restarted,true); Close(&e);
    std::cout << "PASS: cancelled stop completion permits synchronous cleanup retry\n";
  }
  for (bool rejectFailure : {false,true}) {
    napi_env__ e;
    Check(RegisterGoSession(&e,e.Value(napi_object)), "register exports");
    auto id=Start(&e); Check(id && e.error.empty(), "start before consuming settlement failure");
    auto original=Invoke(&e,"goSessionStop",{id});
    if (rejectFailure) { e.failSnapshot=true; e.failReject=1; }
    else e.failResolve=1;
    CompleteCurrentWork(&e);
    Check(original->promise->consumed && original->promise->state == napi_deferred__::Pending,
          "non-ok settlement may consume a token while outcome is unconfirmed");
    Check(Start(&e) == nullptr && !e.error.empty(), "unknown settlement blocks replacement session");
    const auto promiseCount=e.promises.size(), workCount=e.workCreates;
    const auto resolveCount=e.resolveCalls, rejectCount=e.rejectCalls;
    Check(Invoke(&e,"goSessionStop",{id}) == nullptr && !e.error.empty(),
          "duplicate stop reports unknown instead of reusing consumed token");
    Check(e.promises.size() == promiseCount && e.workCreates == workCount &&
          e.resolveCalls == resolveCount && e.rejectCalls == rejectCount,
          "unknown settlement performs no fallback or retry on old token");
    Check(e.resolveCalls == (rejectFailure ? 0u : 1u) && e.rejectCalls == (rejectFailure ? 1u : 0u),
          "settlement failure consumes exactly one token with one API call");
    Close(&e,true);
    std::cout << "PASS: consuming " << (rejectFailure ? "reject" : "resolve")
              << " failure blocks replacement and never retries the token\n";
  }
  std::cout << "Host control-flow stubs only; no HarmonyOS/Go runtime or env teardown claim.\n";
}
