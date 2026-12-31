package main

import (
	"bytes"
	"errors"
	"os"
	"testing"
	"time"

	tun "github.com/sagernet/sing-tun"
	"golang.org/x/sys/unix"
)

// A packet socket supplies a working fd without Linux TUN ioctls.
func TestPlatformTun(t *testing.T) {
	pair, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_DGRAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close(pair[0])
	defer unix.Close(pair[1])
	device, err := openHarmonyTun(pair[0])
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { device.Close() })
	if name, err := device.Name(); err != nil || name != "vpn-tun" {
		t.Fatalf("unexpected interface %q: %v", name, err)
	}
	if err := device.Start(); err != nil {
		t.Fatal(err)
	}
	if err := device.UpdateRouteOptions(tun.Options{}); err != nil {
		t.Fatal(err)
	}
	checkPackets := func(device tun.Tun) {
		t.Helper()
		packet := []byte{0x45, 0, 0, 20}
		buf := make([]byte, 64)
		if _, err := unix.Write(pair[1], packet); err != nil {
			t.Fatal(err)
		}
		if n, err := device.Read(buf); err != nil || !bytes.Equal(buf[:n], packet) {
			t.Fatalf("raw read: %d, %v", n, err)
		}
		if n, err := device.Write(packet); err != nil || n != len(packet) {
			t.Fatalf("raw write: %d, %v", n, err)
		}
		if n, err := unix.Read(pair[1], buf); err != nil || !bytes.Equal(buf[:n], packet) {
			t.Fatalf("unexpected framing: %d, %v", n, err)
		}
	}
	checkPackets(device)
	buf := make([]byte, 64)
	done := make(chan error, 1)
	go func() {
		_, err := device.Read(buf)
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("idle read returned before close: %v", err)
	case <-time.After(20 * time.Millisecond):
	}
	if err := device.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if !errors.Is(err, os.ErrClosed) {
			t.Fatalf("read after close: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("read blocked after close")
	}
	// Hot reload must be able to reuse the platform's original descriptor.
	next, err := openHarmonyTun(pair[0])
	if err != nil {
		t.Fatal(err)
	}
	checkPackets(next)
	if err := next.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestInvalidPlatformTun(t *testing.T) {
	if device, err := openHarmonyTun(-1); err == nil || device != nil {
		t.Fatal("invalid platform descriptor accepted")
	}
}
