package main

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/constant"
	tun "github.com/sagernet/sing-tun"
	"github.com/sagernet/sing/common/control"
	"github.com/sagernet/sing/common/x/list"
)

// One VPN process owns one active box. The host serializes changes and
// deduplicates the full network key, including netId, addresses and routes.
// Only the result of that private path comparison crosses the ABI.
type networkSnapshot struct {
	link        *adapter.NetworkInterface
	servers     []netip.AddrPort
	pathChanged bool
}

func currentNetwork() *networkSnapshot {
	if snapshot := latestNetwork.Load(); snapshot != nil {
		return snapshot
	}
	return &networkSnapshot{}
}

func parseNetwork(raw string, indexOf func(string) int) (*networkSnapshot, error) {
	var input struct {
		Servers     []string `json:"servers"`
		PathChanged bool     `json:"pathChanged"`
		Link        *struct {
			Name      string `json:"name"`
			Type      string `json:"type"`
			MTU       int32  `json:"mtu"`
			Expensive *bool  `json:"expensive"`
		} `json:"link"`
	}
	invalid := errors.New("invalid_argument")
	if len(raw) > 4096 {
		return nil, invalid
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&input) != nil || dec.Decode(new(any)) != io.EOF || input.Servers == nil || len(input.Servers) > 16 {
		return nil, invalid
	}
	l := input.Link
	if l == nil {
		if len(input.Servers) != 0 || input.PathChanged {
			return nil, invalid
		}
		return &networkSnapshot{}, nil
	}
	if l.Name == "" || len(l.Name) >= 16 || l.Name == "vpn-tun" || strings.ContainsAny(l.Name, "\x00/ ") || l.MTU < 0 || l.Expensive == nil {
		return nil, invalid
	}
	link := &adapter.NetworkInterface{
		Interface: control.Interface{Name: l.Name, MTU: int(l.MTU), Flags: net.FlagUp},
		Expensive: *l.Expensive,
	}
	switch l.Type {
	case "wifi":
		link.Type = constant.InterfaceTypeWIFI
	case "cellular":
		link.Type = constant.InterfaceTypeCellular
	case "ethernet":
		link.Type = constant.InterfaceTypeEthernet
	case "other":
		link.Type = constant.InterfaceTypeOther
	default:
		return nil, invalid
	}
	// A netId is not an interface index. Reject a disappearing link so the
	// host can resample instead of treating it as a confirmed loss.
	link.Index = indexOf(l.Name)
	if link.Index <= 0 {
		return nil, errors.New("interface_unavailable")
	}
	return &networkSnapshot{link: link, servers: physicalDNS(input.Servers), pathChanged: input.PathChanged}, nil
}

var (
	latestNetwork atomic.Pointer[networkSnapshot]
	tunNetPrefix4 = netip.MustParsePrefix("172.19.0.0/30")
	tunNetPrefix6 = netip.MustParsePrefix("fdfe:dcba:9876::/126")
)

func physicalDNS(items []string) []netip.AddrPort {
	seen := make(map[netip.AddrPort]struct{}, len(items))
	out := make([]netip.AddrPort, 0, len(items))
	for _, item := range items {
		trimmed := strings.TrimSpace(item)
		if trimmed == "" {
			continue
		}
		var ap netip.AddrPort
		if parsed, err := netip.ParseAddrPort(trimmed); err == nil {
			ap = parsed
		} else {
			host := strings.TrimSuffix(strings.TrimPrefix(trimmed, "["), "]")
			addr, addrErr := netip.ParseAddr(host)
			if addrErr != nil {
				continue
			}
			ap = netip.AddrPortFrom(addr, 53)
		}
		addr := ap.Addr().Unmap()
		if !addr.IsValid() || addr.IsUnspecified() || addr.IsLoopback() || addr.IsMulticast() ||
			tunNetPrefix4.Contains(addr) || tunNetPrefix6.Contains(addr) {
			continue
		}
		normalized := netip.AddrPortFrom(addr, ap.Port())
		if _, dup := seen[normalized]; dup {
			continue
		}
		seen[normalized] = struct{}{}
		out = append(out, normalized)
	}
	return out
}

type harmonyMonitor struct {
	access    sync.Mutex
	callbacks list.List[tun.DefaultInterfaceUpdateCallback]
	mine      []string
}

func (*harmonyMonitor) Start() error { return nil }
func (*harmonyMonitor) Close() error { return nil }

// A default-interface callback asks sing-box to reset live connections.
// DNS and metering are read from the snapshot and need no such callback.
func (next *networkSnapshot) changesPath(previous *networkSnapshot) bool {
	old, link := previous.link, next.link
	if old == nil || link == nil {
		return old != link
	}
	return next.pathChanged || old.Index != link.Index || old.Name != link.Name ||
		old.Type != link.Type || old.MTU != link.MTU
}

func updateNetwork(network adapter.NetworkManager, next *networkSnapshot) error {
	m, ok := network.InterfaceMonitor().(*harmonyMonitor)
	if !ok {
		return errors.New("interface_unavailable")
	}
	if !next.changesPath(currentNetwork()) {
		latestNetwork.Store(next)
		return nil
	}
	m.access.Lock()
	callbacks := m.callbacks.Array()
	m.access.Unlock()
	if len(callbacks) == 0 {
		return errors.New("interface_unavailable")
	}
	latestNetwork.Store(next)
	for _, callback := range callbacks {
		callback(m.DefaultInterface(), 0)
	}
	return nil
}

func (m *harmonyMonitor) DefaultInterface() *control.Interface {
	if link := m.DefaultNetworkInterface(); link != nil {
		return &link.Interface
	}
	return nil
}

func (*harmonyMonitor) DefaultNetworkInterface() *adapter.NetworkInterface {
	return currentNetwork().link
}

func (m *harmonyMonitor) OverrideAndroidVPN() bool { return false }
func (m *harmonyMonitor) AndroidVPNEnabled() bool  { return false }
func (m *harmonyMonitor) RegisterCallback(callback tun.DefaultInterfaceUpdateCallback) *list.Element[tun.DefaultInterfaceUpdateCallback] {
	m.access.Lock()
	defer m.access.Unlock()
	return m.callbacks.PushBack(callback)
}
func (m *harmonyMonitor) UnregisterCallback(element *list.Element[tun.DefaultInterfaceUpdateCallback]) {
	m.access.Lock()
	defer m.access.Unlock()
	m.callbacks.Remove(element)
}
func (m *harmonyMonitor) RegisterMyInterface(name string) {
	m.access.Lock()
	m.mine = append(m.mine, name)
	m.access.Unlock()
}
func (m *harmonyMonitor) MyInterfaces() []string {
	m.access.Lock()
	defer m.access.Unlock()
	return append([]string(nil), m.mine...)
}
