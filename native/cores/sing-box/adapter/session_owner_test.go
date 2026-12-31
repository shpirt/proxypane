package main

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"testing"
	"time"
)

type fakeBox struct {
	starts, closes     int
	startErr, closeErr error
	onClose            func()
}

func (b *fakeBox) Start() error { b.starts++; return b.startErr }
func (b *fakeBox) Close() error {
	b.closes++
	if b.onClose != nil {
		b.onClose()
	}
	return b.closeErr
}

func factory(b *fakeBox, cancels *int) func() (ownedBox, context.Context, context.CancelFunc, error) {
	return func() (ownedBox, context.Context, context.CancelFunc, error) {
		ctx, cancel := context.WithCancel(context.Background())
		return b, ctx, func() {
			*cancels++
			cancel()
		}, nil
	}
}

func TestCleanLifecycle(t *testing.T) {
	var s sessionOwner
	b, cancels := &fakeBox{}, 0
	if err := s.close(); err != nil {
		t.Fatal(err)
	}
	if err := s.start(factory(b, &cancels)); err != nil {
		t.Fatal(err)
	}
	if s.available() {
		t.Fatal("active owner lost")
	}
	if err := s.start(factory(b, &cancels)); err == nil {
		t.Fatal("overlapping start")
	}
	if err := s.close(); err != nil {
		t.Fatal(err)
	}
	if !s.available() || cancels != 1 || b.closes != 1 {
		t.Fatal("cleanup not complete")
	}
	if err := s.close(); err != nil || b.closes != 1 {
		t.Fatal("duplicate close")
	}
	if err := s.start(factory(b, &cancels)); err != nil {
		t.Fatal(err)
	}
	if err := s.close(); err != nil {
		t.Fatal(err)
	}
}

func TestUnconfirmedCleanup(t *testing.T) {
	for _, stage := range []string{"new", "start", "close"} {
		t.Run(stage, func(t *testing.T) {
			var s sessionOwner
			b, cancels := &fakeBox{}, 0
			fault := errors.New("injected failure")
			create := factory(b, &cancels)
			if stage == "new" {
				create = func() (ownedBox, context.Context, context.CancelFunc, error) {
					return nil, nil, func() { cancels++ }, fault
				}
			} else if stage == "start" {
				b.startErr = fault
			} else {
				b.closeErr = fault
			}
			err := s.start(create)
			if stage == "close" {
				if err != nil {
					t.Fatal(err)
				}
				if err = s.close(); err == nil {
					t.Fatal("lost close failure")
				}
			} else if err == nil {
				t.Fatal("lost start failure")
			}
			if cancels != 1 || s.available() {
				t.Fatal("failed owner was forgotten")
			}
			for i := 0; i < 2; i++ {
				if s.close() == nil {
					t.Fatal("unconfirmed cleanup reported success")
				}
				if s.start(factory(&fakeBox{}, &cancels)) == nil {
					t.Fatal("unsafe restart")
				}
			}
			if stage == "close" && b.closes != 1 {
				t.Fatal("retried one-shot close")
			}
			if stage == "start" && b.closes != 0 {
				t.Fatal("double-close after internal rollback")
			}
			if stage != "new" && s.box != b {
				t.Fatal("dropped owner")
			}
		})
	}
}

func TestWithRunningCancelledOnClose(t *testing.T) {
	var s sessionOwner
	opFinishedBeforeClose := false
	b := &fakeBox{}
	b.onClose = func() {
		if !opFinishedBeforeClose {
			t.Error("box.Close ran before in-flight operation finished")
		}
	}
	cancels := 0
	if err := s.withRunning(func(ownedBox, context.Context) error { return nil }); !errors.Is(err, ErrNotRunning) {
		t.Fatalf("expected ErrNotRunning before start, got %v", err)
	}
	if err := s.start(factory(b, &cancels)); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	opErrCh := make(chan error, 1)
	go func() {
		opErrCh <- s.withRunning(func(_ ownedBox, opCtx context.Context) error {
			close(started)
			<-opCtx.Done()
			opFinishedBeforeClose = true
			return opCtx.Err()
		})
	}()
	<-started
	if err := s.close(); err != nil {
		t.Fatal(err)
	}
	if err := <-opErrCh; !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
	if err := s.withRunning(func(ownedBox, context.Context) error { return nil }); !errors.Is(err, ErrNotRunning) {
		t.Fatalf("expected ErrNotRunning after close, got %v", err)
	}
}

func TestStuckOperationLeavesCloseUncertain(t *testing.T) {
	var s sessionOwner
	s.closeWait = 50 * time.Millisecond
	b, cancels := &fakeBox{}, 0
	if err := s.start(factory(b, &cancels)); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	release := make(chan struct{})
	opDone := make(chan struct{})
	defer func() {
		close(release)
		<-opDone
	}()
	go func() {
		defer close(opDone)
		_ = s.withRunning(func(_ ownedBox, _ context.Context) error {
			close(started)
			<-release
			return nil
		})
	}()
	<-started
	if err := s.close(); err == nil {
		t.Fatal("expected timeout error when operation ignores cancellation")
	}
	if b.closes != 0 {
		t.Fatalf("expected box.Close not to be called while operation is stuck, got %d", b.closes)
	}
	if s.available() {
		t.Fatal("owner should remain unavailable after stuck close")
	}
	if err := s.close(); err == nil {
		t.Fatal("repeated close must keep failing as uncertain")
	}
}

func makeDnsPacket(id uint16, truncated bool, marker byte) []byte {
	pkt := make([]byte, 16)
	binary.BigEndian.PutUint16(pkt[:2], id)
	pkt[2] = 0x81
	if truncated {
		pkt[2] |= 0x02
	}
	pkt[15] = marker
	return pkt
}

func startUdpResponder(t *testing.T, reply []byte) string {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	go func() {
		buf := make([]byte, 512)
		for {
			_, addr, rerr := pc.ReadFrom(buf)
			if rerr != nil {
				return
			}
			_, _ = pc.WriteTo(reply, addr)
		}
	}()
	return pc.LocalAddr().String()
}

func startTcpDnsResponder(t *testing.T, reply []byte, closeEarly bool) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				var lenBuf [2]byte
				if _, rerr := io.ReadFull(conn, lenBuf[:]); rerr != nil {
					return
				}
				qlen := int(binary.BigEndian.Uint16(lenBuf[:]))
				if qlen > 0 && qlen <= 4096 {
					q := make([]byte, qlen)
					_, _ = io.ReadFull(conn, q)
				}
				if closeEarly {
					return
				}
				frame := make([]byte, 2+len(reply))
				binary.BigEndian.PutUint16(frame[:2], uint16(len(reply)))
				copy(frame[2:], reply)
				_, _ = conn.Write(frame)
			}(c)
		}
	}()
	return ln.Addr().String()
}

func TestCancelPendingDNS(t *testing.T) {
	for _, network := range []string{"udp", "tcp"} {
		t.Run(network, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			client, server := net.Pipe()
			defer server.Close()
			defer client.Close()
			server.SetDeadline(time.Now().Add(2 * time.Second))
			dial := func(context.Context) (net.Conn, error) { return client, nil }
			udp := dial
			if network == "tcp" {
				primary := startUdpResponder(t, makeDnsPacket(1, true, 0))
				udp = func(ctx context.Context) (net.Conn, error) {
					return (&net.Dialer{}).DialContext(ctx, "udp", primary)
				}
			}
			done := make(chan error, 1)
			go func() {
				_, err := exchangeDnsWithTcpFallback(ctx, udp, dial, []byte{1}, 1)
				done <- err
			}()
			length := 1
			if network == "tcp" {
				length += 2
			}
			if _, err := io.ReadFull(server, make([]byte, length)); err != nil {
				t.Fatal(err)
			}
			cancel()
			select {
			case err := <-done:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("cancelled %s exchange returned %v", network, err)
				}
			case <-time.After(time.Second):
				t.Fatal("read still pending after cancellation")
			}
		})
	}
}

func TestCancelledDNSDoesNotAcceptLateResultOrRetry(t *testing.T) {
	for _, result := range []error{nil, io.EOF} {
		ctx, cancel := context.WithCancel(context.Background())
		resp, err := exchangeDnsServers(ctx, 2, func(idx int) ([]byte, error) {
			if idx != 0 {
				t.Fatal("started secondary after cancellation")
			}
			cancel()
			return []byte{1}, result
		})
		cancel()
		if !errors.Is(err, context.Canceled) || resp != nil {
			t.Fatalf("accepted late result %v, %v", resp, err)
		}
	}
}

func TestLocalDnsTcpFallbackErrorsReachSecondaryServer(t *testing.T) {
	const qid uint16 = 0x1234
	query := makeDnsPacket(qid, false, 0x00)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	// Case 1: Primary UDP returns TC=1, primary TCP fails (early EOF); secondary UDP succeeds -> returns secondary.
	primaryUDP := startUdpResponder(t, makeDnsPacket(qid, true, 0x11))
	primaryTCP := startTcpDnsResponder(t, nil, true)
	secondaryUDP := startUdpResponder(t, makeDnsPacket(qid, false, 0x22))
	secondaryHits := 0
	resp, err := exchangeDnsServers(ctx, 2, func(idx int) ([]byte, error) {
		if idx == 0 {
			return exchangeDnsWithTcpFallback(
				ctx,
				func(c context.Context) (net.Conn, error) { return (&net.Dialer{}).DialContext(c, "udp", primaryUDP) },
				func(c context.Context) (net.Conn, error) { return (&net.Dialer{}).DialContext(c, "tcp", primaryTCP) },
				query, qid,
			)
		}
		secondaryHits++
		return exchangeDnsWithTcpFallback(
			ctx,
			func(c context.Context) (net.Conn, error) { return (&net.Dialer{}).DialContext(c, "udp", secondaryUDP) },
			func(c context.Context) (net.Conn, error) { return nil, errors.New("unexpected tcp dial") },
			query, qid,
		)
	})
	if err != nil {
		t.Fatalf("expected secondary server fallback to succeed, got %v", err)
	}
	if secondaryHits != 1 || resp[15] != 0x22 {
		t.Fatalf("expected secondary response 0x22 (hits=%d), got %#x", secondaryHits, resp[15])
	}

	// Case 2: Primary UDP returns TC=1 and primary TCP returns still-truncated TC=1 -> must reject and hit secondary.
	truncTCP := startTcpDnsResponder(t, makeDnsPacket(qid, true, 0x33), false)
	resp, err = exchangeDnsServers(ctx, 2, func(idx int) ([]byte, error) {
		if idx == 0 {
			return exchangeDnsWithTcpFallback(
				ctx,
				func(c context.Context) (net.Conn, error) { return (&net.Dialer{}).DialContext(c, "udp", primaryUDP) },
				func(c context.Context) (net.Conn, error) { return (&net.Dialer{}).DialContext(c, "tcp", truncTCP) },
				query, qid,
			)
		}
		return exchangeDnsWithTcpFallback(
			ctx,
			func(c context.Context) (net.Conn, error) { return (&net.Dialer{}).DialContext(c, "udp", secondaryUDP) },
			func(c context.Context) (net.Conn, error) { return nil, errors.New("unexpected tcp dial") },
			query, qid,
		)
	})
	if err != nil || resp[15] != 0x22 {
		t.Fatalf("expected still-truncated TCP response to fall back to secondary, got resp=%v err=%v", resp, err)
	}

	// Case 3: Primary UDP returns TC=1 and primary TCP returns full response -> returns primary TCP without hitting secondary.
	goodTCP := startTcpDnsResponder(t, makeDnsPacket(qid, false, 0x44), false)
	resp, err = exchangeDnsServers(ctx, 2, func(idx int) ([]byte, error) {
		if idx == 0 {
			return exchangeDnsWithTcpFallback(
				ctx,
				func(c context.Context) (net.Conn, error) { return (&net.Dialer{}).DialContext(c, "udp", primaryUDP) },
				func(c context.Context) (net.Conn, error) { return (&net.Dialer{}).DialContext(c, "tcp", goodTCP) },
				query, qid,
			)
		}
		t.Fatal("secondary server should not be called when primary TCP succeeds")
		return nil, nil
	})
	if err != nil || resp[15] != 0x44 {
		t.Fatalf("expected primary TCP response 0x44, got resp=%v err=%v", resp, err)
	}
}

func TestReloadLifecycleAndFailureLatch(t *testing.T) {
	var s sessionOwner
	cancels := 0
	b1 := &fakeBox{}
	b2 := &fakeBox{}
	b3 := &fakeBox{}

	if err := s.start(factory(b1, &cancels)); err != nil {
		t.Fatalf("initial start failed: %v", err)
	}
	if err := s.close(); err != nil {
		t.Fatalf("first close failed: %v", err)
	}
	if !s.available() || cancels != 1 || b1.closes != 1 {
		t.Fatal("expected clean owner reset after first close")
	}
	if err := s.start(factory(b2, &cancels)); err != nil {
		t.Fatalf("reload start failed: %v", err)
	}
	if err := s.close(); err != nil {
		t.Fatalf("second close failed: %v", err)
	}
	if !s.available() || cancels != 2 || b2.closes != 1 {
		t.Fatal("expected clean owner reset after second close")
	}

	// Failure during reload start latches uncertain = true and refuses both start and close.
	b3.startErr = errors.New("reload start failed")
	if err := s.start(factory(b3, &cancels)); err == nil {
		t.Fatal("expected reload start failure")
	}
	if s.available() || cancels != 3 {
		t.Fatal("expected uncertain latch after reload start failure")
	}
	if s.start(factory(&fakeBox{}, &cancels)) == nil {
		t.Fatal("expected start refusal after uncertain reload failure")
	}
	if s.close() == nil {
		t.Fatal("expected close refusal after uncertain reload failure")
	}
}
