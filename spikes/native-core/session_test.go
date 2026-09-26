package main

import (
	"runtime"
	"sync"
	"testing"
	"time"
)

func mustStart(t *testing.T, id uint32) *probeSession {
	t.Helper()
	if !startSession(id) {
		t.Fatal("start rejected")
	}
	s := currentSession(id)
	t.Cleanup(func() {
		cancelSession(id)
		select {
		case <-s.done:
			releaseSession(id)
		case <-time.After(time.Second):
			t.Error("cleanup did not stop producer")
		}
	})
	return s
}

func receiveEvent(t *testing.T, s *probeSession, sequence uint32) {
	t.Helper()
	select {
	case event, ok := <-s.events:
		var expected uint32
		for i := uint32(0); i < 32768; i++ {
			expected += uint32(byte(i+sequence)) * (i%251 + 1)
		}
		if !ok || event.sequence != sequence || event.checksum != expected {
			t.Fatalf("event: %+v, open=%t, expected sequence=%d checksum=%d", event, ok, sequence, expected)
		}
	case <-time.After(time.Second):
		t.Fatal("event timeout")
	}
}

func stopAndRelease(t *testing.T, s *probeSession) {
	t.Helper()
	cancelSession(s.id)
	select {
	case <-s.done:
	case <-time.After(time.Second):
		t.Fatal("stop timeout")
	}
	joinSession(s.id)
	if len(s.retained) != 0 {
		t.Fatal("heap window retained after stop")
	}
	releaseSession(s.id)
	if currentSession(s.id) != nil {
		t.Fatal("completed session remains registered")
	}
}

func TestSessionLifecycle(t *testing.T) {
	for _, id := range []uint32{1, 2, 3} {
		s := mustStart(t, id)
		if startSession(id + 10) {
			t.Fatal("concurrent session accepted")
		}
		for sequence := uint32(1); sequence <= 10; sequence++ {
			receiveEvent(t, s, sequence)
		}
		stopAndRelease(t, s)
		if s.allocated.Load() < 327680 {
			t.Fatal("allocation counter")
		}
	}
}

func TestFailedStartAndStaleOperationsPreserveSession(t *testing.T) {
	if startSession(0) {
		t.Fatal("zero ID accepted")
	}
	s := mustStart(t, 100)
	if startSession(101) || currentSession(s.id) != s {
		t.Fatal("busy start replaced current session")
	}
	cancelSession(101)
	joinSession(101)
	releaseSession(101)
	releaseSession(s.id)
	if currentSession(s.id) != s {
		t.Fatal("stale operation or early release removed active session")
	}
	receiveEvent(t, s, 1)
	cancelSession(s.id)
	select {
	case <-s.done:
	case <-time.After(time.Second):
		t.Fatal("stop timeout")
	}
	if startSession(101) {
		t.Fatal("new session accepted before release")
	}
	stopAndRelease(t, s)
	next := mustStart(t, 101)
	cancelSession(s.id)
	joinSession(s.id)
	releaseSession(s.id)
	receiveEvent(t, next, 1)
	stopAndRelease(t, next)
}

func TestCancelImmediateAndBlockedProducer(t *testing.T) {
	for _, blocked := range []bool{false, true} {
		t.Run(map[bool]string{false: "immediate", true: "full-channel"}[blocked], func(t *testing.T) {
			s := mustStart(t, 200)
			if blocked {
				deadline := time.After(time.Second)
				ticker := time.NewTicker(time.Millisecond)
				defer ticker.Stop()
				// Observe the fifth allocation while the first four events occupy the queue.
				// No consumer runs, so the producer must wait at the bounded send.
				for len(s.events) != 4 || s.allocated.Load() < 5*32768 {
					select {
					case <-ticker.C:
					case <-deadline:
						t.Fatal("producer never reached a full channel")
					}
				}
				if s.produced.Load() != 4 {
					t.Fatal("producer bypassed bounded channel")
				}
			}
			stopAndRelease(t, s)
			produced := s.produced.Load()
			time.Sleep(40 * time.Millisecond)
			if produced != s.produced.Load() {
				t.Fatal("producer changed after done")
			}
			for sequence := uint32(1); uint64(sequence) <= produced; sequence++ {
				receiveEvent(t, s, sequence)
			}
			if _, open := <-s.events; open {
				t.Fatal("event stream remained open after join")
			}
		})
	}
}

func TestConcurrentCancelAndJoin(t *testing.T) {
	s := mustStart(t, 300)
	receiveEvent(t, s, 1)
	var workers sync.WaitGroup
	for i := 0; i < 16; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			cancelSession(s.id)
			joinSession(s.id)
		}()
	}
	joined := make(chan struct{})
	go func() { workers.Wait(); close(joined) }()
	select {
	case <-joined:
	case <-time.After(time.Second):
		t.Fatal("concurrent cancel/join did not finish")
	}
	stopAndRelease(t, s)
}

func TestRepeatedSessionsResourceObservations(t *testing.T) {
	// This is a host-side bounded observation, not a target memory-pressure test.
	var active *probeSession
	t.Cleanup(func() {
		if active != nil {
			cancelSession(active.id)
			select {
			case <-active.done:
				releaseSession(active.id)
			case <-time.After(time.Second):
				t.Error("resource observation cleanup did not stop producer")
			}
		}
	})
	runtime.GC()
	var initial, latest runtime.MemStats
	runtime.ReadMemStats(&initial)
	initialGoroutines := runtime.NumGoroutine()
	for round := uint32(1); round <= 100; round++ {
		if !startSession(1000 + round) {
			t.Fatal("restart rejected")
		}
		active = currentSession(1000 + round)
		receiveEvent(t, active, 1)
		stopAndRelease(t, active)
		active = nil // Do not retain completed sessions in the observation harness.
		if round%20 == 0 {
			runtime.GC()
			runtime.ReadMemStats(&latest)
			t.Logf("host rounds=%d heapAlloc=%d totalAllocDelta=%d GC=%d goroutines=%d baselineGoroutines=%d",
				round, latest.HeapAlloc, latest.TotalAlloc-initial.TotalAlloc, latest.NumGC-initial.NumGC,
				runtime.NumGoroutine(), initialGoroutines)
		}
	}
	if latest.TotalAlloc-initial.TotalAlloc < 100*32768 {
		t.Fatal("expected actual load allocations were not observed")
	}
}
