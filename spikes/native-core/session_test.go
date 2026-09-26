package main

import (
	"testing"
	"time"
)

func TestSessionLifecycle(t *testing.T) {
	for _, id := range []uint32{1, 2, 3} {
		if !startSession(id) || startSession(id+10) {
			t.Fatal("session exclusivity")
		}
		s := currentSession(id)
		for sequence := uint32(1); sequence <= 10; sequence++ {
			select {
			case e := <-s.events:
				var expected uint32
				for i := uint32(0); i < 32768; i++ {
					expected += uint32(byte(i+sequence)) * (i%251 + 1)
				}
				if e.sequence != sequence || e.checksum != expected {
					t.Fatalf("event: %+v", e)
				}
			case <-time.After(time.Second):
				t.Fatal("event timeout")
			}
		}
		s.once.Do(func() { close(s.cancel) })
		select {
		case <-s.done:
		case <-time.After(time.Second):
			t.Fatal("stop timeout")
		}
		if s.allocated.Load() < 327680 {
			t.Fatal("allocation counter")
		}
		sessions.Lock()
		sessions.current = nil
		sessions.Unlock()
	}
}

func TestCancelImmediateAndBlockedProducer(t *testing.T) {
	for _, pause := range []time.Duration{0, 160 * time.Millisecond} {
		if !startSession(100) {
			t.Fatal("start rejected")
		}
		s := currentSession(100)
		if currentSession(101) != nil {
			t.Fatal("stale ID selected active session")
		}
		time.Sleep(pause)
		s.once.Do(func() { close(s.cancel) })
		s.once.Do(func() { close(s.cancel) })
		select {
		case <-s.done:
		case <-time.After(time.Second):
			t.Fatal("blocked producer did not cancel")
		}
		before := s.produced.Load()
		time.Sleep(40 * time.Millisecond)
		if before != s.produced.Load() {
			t.Fatal("producer changed after done")
		}
		if len(s.retained) != 0 {
			t.Fatal("heap window retained after stop")
		}
		sessions.Lock()
		sessions.current = nil
		sessions.Unlock()
	}
}
