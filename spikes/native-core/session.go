package main

/*
#include <stdint.h>
typedef int32_t (*pp_observer)(uintptr_t, uint32_t, uint32_t, uint32_t);
static inline int32_t pp_observe(uintptr_t fn, uintptr_t context, uint32_t id, uint32_t seq, uint32_t checksum) {
 return ((pp_observer)fn)(context,id,seq,checksum);
}
*/
import "C"
import (
	"runtime"
	"sync"
	"sync/atomic"
	"time"
)

type probeEvent struct {
	sequence uint32
	checksum uint32
}
type probeSession struct {
	id            uint32
	cancel        chan struct{}
	done          chan struct{}
	events        chan probeEvent
	once          sync.Once
	produced      atomic.Uint64
	allocated     atomic.Uint64
	baselineAlloc uint64
	retained      [][]byte
	observer      uintptr
	context       uintptr
}

var sessions struct {
	sync.Mutex
	current *probeSession
}

func startSession(id uint32) bool { return startObservedSession(id, 0, 0) }
func startObservedSession(id uint32, observer uintptr, context uintptr) bool {
	sessions.Lock()
	defer sessions.Unlock()
	if id == 0 || sessions.current != nil {
		return false
	}
	s := &probeSession{id: id, cancel: make(chan struct{}), done: make(chan struct{}), events: make(chan probeEvent, 4)}
	var initial runtime.MemStats
	runtime.ReadMemStats(&initial)
	s.baselineAlloc = initial.TotalAlloc
	s.observer = observer
	s.context = context
	s.retained = make([][]byte, 4)
	sessions.current = s
	go func() {
		defer close(s.done)
		defer func() { s.retained = nil }()
		defer close(s.events)
		ticker := time.NewTicker(20 * time.Millisecond)
		defer ticker.Stop()
		for sequence := uint32(1); ; sequence++ {
			select {
			case <-s.cancel:
				return
			case <-ticker.C:
			}
			block := make([]byte, 32768)
			var checksum uint32
			for i := range block {
				block[i] = byte(uint32(i) + sequence)
				checksum += uint32(block[i]) * (uint32(i)%251 + 1)
			}
			s.retained[sequence%4] = block
			s.allocated.Add(uint64(len(block)))
			if sequence%8 == 0 {
				runtime.GC()
			}
			runtime.KeepAlive(block)
			if s.observer != 0 && C.pp_observe(C.uintptr_t(s.observer), C.uintptr_t(s.context), C.uint32_t(s.id), C.uint32_t(sequence), C.uint32_t(checksum)) != 0 {
				return
			}
			select {
			case <-s.cancel:
				return
			case s.events <- probeEvent{sequence, checksum}:
				s.produced.Add(1)
			}
		}
	}()
	return true
}
func currentSession(id uint32) *probeSession {
	sessions.Lock()
	defer sessions.Unlock()
	if sessions.current != nil && sessions.current.id == id {
		return sessions.current
	}
	return nil
}

func cancelSession(id uint32) {
	if s := currentSession(id); s != nil {
		s.once.Do(func() { close(s.cancel) })
	}
}

func joinSession(id uint32) {
	if s := currentSession(id); s != nil {
		<-s.done
	}
}

func releaseSession(id uint32) {
	sessions.Lock()
	defer sessions.Unlock()
	if sessions.current != nil && sessions.current.id == id {
		select {
		case <-sessions.current.done:
			sessions.current = nil
		default:
		}
	}
}

//export PpGoSessionStart
func PpGoSessionStart(id C.uint32_t) C.int32_t {
	if startSession(uint32(id)) {
		return 0
	}
	return -1
}

//export PpGoSessionStartObserved
func PpGoSessionStartObserved(id C.uint32_t, observer C.uintptr_t, context C.uintptr_t) C.int32_t {
	if observer == 0 || context == 0 {
		return -1
	}
	if startObservedSession(uint32(id), uintptr(observer), uintptr(context)) {
		return 0
	}
	return -1
}

// PpGoSessionNext writes only into caller-owned scalar storage during this call.
//
//export PpGoSessionNext
func PpGoSessionNext(id C.uint32_t, sequence *C.uint32_t, checksum *C.uint32_t) C.int32_t {
	s := currentSession(uint32(id))
	if s == nil || sequence == nil || checksum == nil {
		return -1
	}
	event, ok := <-s.events
	if !ok {
		return 0
	}
	*sequence = C.uint32_t(event.sequence)
	*checksum = C.uint32_t(event.checksum)
	return 1
}

//export PpGoSessionCancel
func PpGoSessionCancel(id C.uint32_t) {
	cancelSession(uint32(id))
}

//export PpGoSessionJoin
func PpGoSessionJoin(id C.uint32_t) {
	joinSession(uint32(id))
}

//export PpGoSessionRelease
func PpGoSessionRelease(id C.uint32_t) {
	releaseSession(uint32(id))
}

// Metric indices: produced, allocated bytes, heap allocation bytes, GC count, active Go worker.
//
//export PpGoSessionMetric
func PpGoSessionMetric(id C.uint32_t, metric C.int32_t) C.uint64_t {
	s := currentSession(uint32(id))
	if s == nil {
		return 0
	}
	switch metric {
	case 0:
		return C.uint64_t(s.produced.Load())
	case 1:
		return C.uint64_t(s.allocated.Load())
	case 2, 3, 5:
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		if metric == 5 {
			return C.uint64_t(m.TotalAlloc - s.baselineAlloc)
		}
		if metric == 2 {
			return C.uint64_t(m.HeapAlloc)
		}
		return C.uint64_t(m.NumGC)
	case 4:
		select {
		case <-s.done:
			return 0
		default:
			return 1
		}
	}
	return 0
}
