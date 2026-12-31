package main

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"sync"
	"time"
)

// ErrNotRunning indicates the core session is not currently active for runtime control.
var ErrNotRunning = errors.New("not_running")

// A Box's Start closes internally on failure and discards that close result; Close itself is
// one-shot. Never infer successful cleanup from a second Close returning os.ErrClosed or a
// missing instance.
type ownedBox interface {
	Start() error
	Close() error
}

type sessionOwner struct {
	mu        sync.Mutex
	box       ownedBox
	cancel    context.CancelFunc
	opCtx     context.Context
	opCancel  context.CancelFunc
	starting  bool
	closing   bool
	uncertain bool
	activeOps sync.WaitGroup
	closeWait time.Duration
}

func (s *sessionOwner) availableLocked() bool {
	return s.box == nil && !s.uncertain && !s.starting && !s.closing
}

func (s *sessionOwner) available() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.availableLocked()
}

func (s *sessionOwner) start(create func() (ownedBox, context.Context, context.CancelFunc, error)) error {
	s.mu.Lock()
	if !s.availableLocked() {
		s.mu.Unlock()
		return errors.New("session resources still owned")
	}
	// New can fail after creating services without returning their owner.
	// Start can close internally without reporting the cleanup outcome.
	// Both require process teardown if they fail, not a fresh in-process start.
	s.starting = true
	s.uncertain = true
	s.mu.Unlock()

	created, boxCtx, cancel, err := create()
	if err == nil {
		err = created.Start()
	}

	s.mu.Lock()
	s.box = created
	s.cancel = cancel
	s.starting = false
	if err != nil {
		s.mu.Unlock()
		if cancel != nil {
			cancel()
		}
		return err
	}
	if boxCtx == nil {
		boxCtx = context.Background()
	}
	s.opCtx, s.opCancel = context.WithCancel(boxCtx)
	s.uncertain = false
	s.mu.Unlock()
	return nil
}

func (s *sessionOwner) withRunning(fn func(b ownedBox, opCtx context.Context) error) error {
	s.mu.Lock()
	if s.box == nil || s.uncertain || s.starting || s.closing {
		s.mu.Unlock()
		return ErrNotRunning
	}
	b, opCtx := s.box, s.opCtx
	s.activeOps.Add(1)
	s.mu.Unlock()

	defer s.activeOps.Done()
	return fn(b, opCtx)
}

func (s *sessionOwner) close() error {
	s.mu.Lock()
	if s.starting {
		s.mu.Unlock()
		return errors.New("start in progress")
	}
	if s.closing {
		s.mu.Unlock()
		return errors.New("close in progress")
	}
	if s.uncertain {
		s.mu.Unlock()
		return errors.New("cleanup unconfirmed; process teardown required")
	}
	if s.box == nil {
		s.mu.Unlock()
		return nil
	}
	s.closing = true
	s.uncertain = true
	b, cancel, opCancel := s.box, s.cancel, s.opCancel
	wait := s.closeWait
	if wait <= 0 {
		wait = 5 * time.Second
	}
	s.mu.Unlock()

	if opCancel != nil {
		opCancel()
	}
	done := make(chan struct{})
	go func() {
		s.activeOps.Wait()
		close(done)
	}()
	timer := time.NewTimer(wait)
	select {
	case <-done:
		timer.Stop()
	case <-timer.C:
		if cancel != nil {
			cancel()
		}
		s.mu.Lock()
		s.closing = false
		s.mu.Unlock()
		return errors.New("runtime operations did not cancel before close")
	}

	err := b.Close()
	if cancel != nil {
		cancel()
	}

	s.mu.Lock()
	s.closing = false
	if err != nil {
		s.mu.Unlock()
		return err
	}
	s.box, s.cancel, s.opCtx, s.opCancel, s.uncertain = nil, nil, nil, nil, false
	s.mu.Unlock()
	return nil
}

// DialContext only covers connection establishment. Each exchange owns its
// sockets, so cancellation can interrupt even a blocked read or write.
func closeDNSOnCancel(ctx context.Context, conn net.Conn) func() {
	closeConn := sync.OnceFunc(func() { _ = conn.Close() })
	stop := context.AfterFunc(ctx, closeConn)
	return func() {
		stop()
		closeConn()
	}
}

// exchangeDnsWithTcpFallback sends a DNS query over UDP and, when TC=1 is set, requires a full,
// non-truncated TCP response with matching query ID; TCP failures return an error so callers can
// try the next upstream server instead of returning a truncated UDP payload.
func exchangeDnsWithTcpFallback(
	ctx context.Context,
	dialUDP func(context.Context) (net.Conn, error),
	dialTCP func(context.Context) (net.Conn, error),
	payload []byte,
	queryID uint16,
) (response []byte, err error) {
	defer func() {
		if ctx.Err() != nil {
			response, err = nil, ctx.Err()
		}
	}()
	conn, err := dialUDP(ctx)
	if err != nil {
		return nil, err
	}
	defer closeDNSOnCancel(ctx, conn)()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	if _, err = conn.Write(payload); err != nil {
		return nil, err
	}
	buf := make([]byte, 4096)
	n, err := conn.Read(buf)
	if err != nil {
		return nil, err
	}
	if n < 12 {
		return nil, errors.New("local dns: short udp response")
	}
	if binary.BigEndian.Uint16(buf[:2]) != queryID {
		return nil, errors.New("local dns: mismatched response id")
	}
	truncated := (buf[2] & 0x02) != 0
	if !truncated {
		out := make([]byte, n)
		copy(out, buf[:n])
		return out, nil
	}

	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	tcpConn, err := dialTCP(ctx)
	if err != nil {
		return nil, err
	}
	defer closeDNSOnCancel(ctx, tcpConn)()
	if deadline, ok := ctx.Deadline(); ok {
		_ = tcpConn.SetDeadline(deadline)
	}
	frame := make([]byte, 2+len(payload))
	binary.BigEndian.PutUint16(frame[:2], uint16(len(payload)))
	copy(frame[2:], payload)
	if _, err = tcpConn.Write(frame); err != nil {
		return nil, err
	}
	var lenBuf [2]byte
	if _, err = io.ReadFull(tcpConn, lenBuf[:]); err != nil {
		return nil, err
	}
	respLen := int(binary.BigEndian.Uint16(lenBuf[:]))
	if respLen < 12 || respLen > 65535 {
		return nil, errors.New("local dns: invalid tcp response length")
	}
	tcpBuf := make([]byte, respLen)
	if _, err = io.ReadFull(tcpConn, tcpBuf); err != nil {
		return nil, err
	}
	if binary.BigEndian.Uint16(tcpBuf[:2]) != queryID {
		return nil, errors.New("local dns: mismatched tcp response id")
	}
	if (tcpBuf[2] & 0x02) != 0 {
		return nil, errors.New("local dns: tcp response still truncated")
	}
	return tcpBuf, nil
}

func exchangeDnsServers[T any](ctx context.Context, count int, exchangeOne func(int) (T, error)) (T, error) {
	var empty T
	var lastErr error
	for i := 0; i < count; i++ {
		if ctx.Err() != nil {
			return empty, ctx.Err()
		}
		resp, err := exchangeOne(i)
		if ctx.Err() != nil {
			return empty, ctx.Err()
		}
		if err == nil {
			return resp, nil
		}
		lastErr = err
	}
	if lastErr == nil {
		return empty, errors.New("local dns: no physical network dns servers available")
	}
	return empty, lastErr
}
