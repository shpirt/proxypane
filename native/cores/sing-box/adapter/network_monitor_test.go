package main

import (
	"context"
	"net"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/constant"
	"github.com/sagernet/sing-box/log"
	"github.com/sagernet/sing-box/option"
	"github.com/sagernet/sing-box/route"
	tun "github.com/sagernet/sing-tun"
	"github.com/sagernet/sing/common/logger"
	"github.com/sagernet/sing/service"
	"github.com/sagernet/sing/service/pause"
)

type testPlatform struct {
	adapter.PlatformInterface
	monitor *harmonyMonitor
	updates chan context.Context
}

func (*testPlatform) UsePlatformDefaultInterfaceMonitor() bool { return true }
func (*testPlatform) UsePlatformNetworkInterfaces() bool       { return false }
func (*testPlatform) UsePlatformWIFIMonitor() bool             { return true }
func (p *testPlatform) ReadWIFIState(ctx context.Context) adapter.WIFIState {
	p.updates <- ctx
	return adapter.WIFIState{}
}
func (p *testPlatform) CreateDefaultInterfaceMonitor(logger.Logger) tun.DefaultInterfaceMonitor {
	return p.monitor
}

type inbounds struct{ adapter.InboundManager }
type outbounds struct{ adapter.OutboundManager }
type testRouter struct {
	adapter.Router
	resets chan struct{}
	hold   chan struct{}
}

func (inbounds) Inbounds() []adapter.Inbound    { return nil }
func (outbounds) Outbounds() []adapter.Outbound { return nil }
func (r *testRouter) ResetNetwork() {
	hold := r.hold
	r.hold = nil
	r.resets <- struct{}{}
	if hold != nil {
		<-hold
	}
}

func TestNetworkInput(t *testing.T) {
	lookup := func(name string) int {
		if name == "test0" {
			return 201
		}
		return 0
	}
	const valid = `{"servers":["192.0.2.1","192.0.2.1:53","::1","172.19.0.2","::ffff:172.19.0.1","fdfe:dcba:9876::2","invalid","2001:db8::1"],"link":{"name":"test0","type":"ethernet","mtu":1500,"expensive":false}}`
	got, err := parseNetwork(valid, lookup)
	if err != nil || got.link == nil || got.link.Index != 201 || got.link.MTU != 1500 || got.link.Type != constant.InterfaceTypeEthernet ||
		len(got.servers) != 2 || got.servers[0].String() != "192.0.2.1:53" || got.servers[1].String() != "[2001:db8::1]:53" {
		t.Fatalf("invalid network snapshot: %+v, %v", got, err)
	}
	for _, bad := range []string{
		"", "{}", "null", valid + "{}", `{"servers":["192.0.2.1"]}`, `{"servers":[], "unknown":true}`,
		strings.Repeat(" ", 4096) + valid, `{"servers":[` + strings.Repeat(`"192.0.2.1",`, 16) + `"192.0.2.1"]}`,
		strings.Replace(valid, "ethernet", "vpn", 1),
		strings.Replace(valid, "test0", "missing", 1),
		strings.Replace(valid, "test0", "test0\u0000", 1),
		strings.Replace(valid, "1500", "-1", 1),
		strings.Replace(valid, "false", "null", 1),
	} {
		if _, err := parseNetwork(bad, lookup); err == nil {
			t.Fatal("accepted invalid snapshot or unresolved interface")
		}
	}
	offline, err := parseNetwork(`{"servers":[]}`, lookup)
	if err != nil || offline.link != nil || len(offline.servers) != 0 {
		t.Fatal("explicit offline snapshot must clear both link and DNS")
	}
}

// Exercise the pinned network manager and pause manager, including their
// registration order, reentrant DefaultInterface read and deferred reset.
func TestNetworkMonitor(t *testing.T) {
	synctest.Test(t, func(t *testing.T) { testNetworkMonitor(t, false) })
}

func TestNetworkMonitorOfflineStart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) { testNetworkMonitor(t, true) })
}

func testNetworkMonitor(t *testing.T, startOffline bool) {
	defer latestNetwork.Store(nil)
	snapshot := func(raw string, index int) *networkSnapshot {
		next, err := parseNetwork(raw, func(string) int { return index })
		if err != nil {
			t.Fatal(err)
		}
		return next
	}
	cell := snapshot(`{"servers":[],"link":{"name":"testcell","type":"cellular","mtu":1400,"expensive":true}}`, 201)
	wifi := snapshot(`{"servers":[],"link":{"name":"testwifi","type":"wifi","mtu":1500,"expensive":false}}`, 202)
	if cell.link.Type != constant.InterfaceTypeCellular || !cell.link.Expensive || wifi.link.Type != constant.InterfaceTypeWIFI {
		t.Fatal("incorrect network capabilities")
	}
	if startOffline {
		latestNetwork.Store(&networkSnapshot{})
	} else {
		latestNetwork.Store(cell)
	}
	m := &harmonyMonitor{}
	resets := make(chan struct{}, 8)
	ctx := pause.WithDefaultManager(context.Background())
	updates := make(chan context.Context, 8)
	ctx = service.ContextWith[adapter.PlatformInterface](ctx, &testPlatform{monitor: m, updates: updates})
	ctx = service.ContextWith[adapter.InboundManager](ctx, inbounds{})
	ctx = service.ContextWith[adapter.OutboundManager](ctx, outbounds{})
	router := &testRouter{resets: resets}
	ctx = service.ContextWith[adapter.Router](ctx, router)
	state := service.FromContext[pause.Manager](ctx)
	logger := log.NewNOPFactory().Logger()
	cm := route.NewConnectionManager(ctx, logger)
	ctx = service.ContextWith[adapter.ConnectionManager](ctx, cm)
	manager, err := route.NewNetworkManager(ctx, logger, option.RouteOptions{AutoDetectInterface: true}, option.DNSOptions{})
	if err != nil {
		t.Fatal(err)
	}
	scope := adapter.NewScope(ctx, logger)
	defer func() {
		if err := scope.Close(); err != nil || m.callbacks.Len() != 0 || len(resets) != 0 {
			t.Errorf("incomplete teardown or duplicate reset: %v", err)
		}
	}()
	for _, stage := range adapter.ListStartStages {
		if err := manager.Start(stage, scope); err != nil {
			t.Fatal(err)
		}
	}
	check := func(want *adapter.NetworkInterface) {
		t.Helper()
		got := manager.DefaultNetworkInterface()
		if state.IsNetworkPaused() != (want == nil) || (got == nil) != (want == nil) ||
			(got != nil && (got.Index != want.Index || got.Type != want.Type || got.Expensive != want.Expensive)) {
			t.Fatalf("paused=%v default=%+v want=%+v", state.IsNetworkPaused(), got, want)
		}
	}
	publish := func(snapshot *networkSnapshot) {
		if err := updateNetwork(manager, snapshot); err != nil {
			t.Error(err)
		}
	}
	if startOffline {
		synctest.Wait()
		check(nil)
		if len(resets) != 0 || len(updates) != 0 {
			t.Fatal("offline startup must pause without resetting or reading Wi-Fi")
		}
		publish(cell)
		synctest.Wait()
		check(cell.link)
		if len(resets) != 1 || len(updates) != 1 {
			t.Fatal("first available link must wake and reset exactly once")
		}
		<-resets
		return
	}
	check(cell.link)
	initial := <-updates
	synctest.Wait()
	// Previously the core's own 1 s confirmation reset a switch at 900 ms
	// before the host debounce expired. The second reset tore down new dials.
	start := time.Now()
	time.AfterFunc(900*time.Millisecond, func() {
		time.AfterFunc(250*time.Millisecond, func() { publish(wifi) })
	})
	select {
	case <-resets:
		if time.Since(start) != 1150*time.Millisecond {
			t.Fatal("a reset ran outside the host debounce")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("missing switch reset")
	}
	a, b := net.Pipe()
	defer b.Close()
	c := cm.TrackConn(a)
	defer c.Close()
	time.Sleep(2 * time.Second)
	synctest.Wait()
	check(wifi.link)
	if len(resets) != 0 || cm.Count() != 1 || b.SetReadDeadline(time.Now().Add(time.Millisecond)) != nil {
		t.Fatal("duplicate startup reset closed a newly established connection")
	}
	metered := *wifi.link
	metered.Expensive = true
	dns := physicalDNS([]string{"192.0.2.2"})
	for _, next := range []*networkSnapshot{{link: wifi.link, servers: dns}, {link: &metered, servers: dns}, wifi} {
		publish(next)
		synctest.Wait()
		check(next.link)
		if latestNetwork.Load() != next || len(resets) != 0 || cm.Count() != 1 {
			t.Fatal("DNS or metering refresh discarded the snapshot or reset a live connection")
		}
	}
	sameInterface := snapshot(`{"pathChanged":true,"servers":[],"link":{"name":"testwifi","type":"wifi","mtu":1500,"expensive":false}}`, 202)
	newIndex := *wifi.link
	newIndex.Index++
	newMTU := newIndex
	newMTU.MTU--
	for _, next := range []*networkSnapshot{sameInterface, {link: &newIndex}, {link: &newMTU}, {}, wifi, cell} {
		publish(next)
		check(next.link)
		synctest.Wait()
		if len(resets) != 1 || latestNetwork.Load() != next || cm.Count() != 0 {
			t.Fatalf("expected one reset, got %d for %+v", len(resets), next.link)
		}
		<-resets
	}
	// On loss, even a pending online callback must be cancelled.
	current := initial
	for len(updates) != 0 {
		current = <-updates
	}
	publish(&networkSnapshot{})
	synctest.Wait()
	if current.Err() == nil || len(resets) != 1 {
		t.Fatal("offline transition retained a stale interface update or missed its reset")
	}
	<-resets
	// Loss while an earlier reset is inside the router must queue behind
	// it. The host can await a notification, but not the upstream goroutine.
	hold := make(chan struct{})
	router.hold = hold
	publish(cell)
	<-resets
	publish(&networkSnapshot{})
	check(nil)
	concurrent := len(resets)
	close(hold)
	synctest.Wait()
	if concurrent != 0 || len(resets) != 1 {
		t.Fatal("loss reset overlapped the in-flight reset or was dropped")
	}
	<-resets
}
