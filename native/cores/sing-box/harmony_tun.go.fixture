package main

import (
	"os"

	tun "github.com/sagernet/sing-tun"
	"golang.org/x/sys/unix"
)

const harmonyTunName = "vpn-tun"

// VpnConnection supplies raw IP packets, not Linux virtio frames. Implement
// the portable tun.Tun interface without probing TUNGETIFF (denied on OHOS).
type harmonyTun struct{ *os.File }

func openHarmonyTun(fd int) (tun.Tun, error) {
	duplicate, err := unix.FcntlInt(uintptr(fd), unix.F_DUPFD_CLOEXEC, 3)
	if err != nil {
		return nil, os.NewSyscallError("duplicate tun", err)
	}
	// Nonblocking mode is shared with the original, which the platform
	// retains only for teardown. Enable Go's poller so Close interrupts Read.
	if err := unix.SetNonblock(duplicate, true); err != nil {
		unix.Close(duplicate)
		return nil, os.NewSyscallError("set nonblock", err)
	}
	return &harmonyTun{os.NewFile(uintptr(duplicate), harmonyTunName)}, nil
}

func (t *harmonyTun) Name() (string, error) { return harmonyTunName, nil }

// The platform has already started the interface and owns its routes.
func (t *harmonyTun) Start() error                         { return nil }
func (t *harmonyTun) UpdateRouteOptions(tun.Options) error { return nil }
