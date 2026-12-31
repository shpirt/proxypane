package main

import (
	"context"
	"strings"
	"testing"

	box "github.com/sagernet/sing-box"
	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/adapter/certificate"
	"github.com/sagernet/sing-box/adapter/endpoint"
	"github.com/sagernet/sing-box/adapter/inbound"
	"github.com/sagernet/sing-box/adapter/outbound"
	boxService "github.com/sagernet/sing-box/adapter/service"
	"github.com/sagernet/sing-box/dns"
	"github.com/sagernet/sing-box/dns/transport"
	_ "github.com/sagernet/sing-box/experimental/clashapi"
	"github.com/sagernet/sing-box/experimental/clashmode"
	"github.com/sagernet/sing-box/log"
	"github.com/sagernet/sing-box/option"
	"github.com/sagernet/sing-box/protocol/direct"
	"github.com/sagernet/sing-box/protocol/group"
	tun "github.com/sagernet/sing-tun"
	M "github.com/sagernet/sing/common/metadata"
	"github.com/sagernet/sing/service"
	"github.com/sagernet/sing/service/filemanager"
)

type quietWriter struct{}

func (quietWriter) WriteMessage(log.Level, string) {}

func routingContext(dir string) context.Context {
	out := outbound.NewRegistry()
	direct.RegisterOutbound(out)
	group.RegisterSelector(out)
	servers := dns.NewTransportRegistry()
	transport.RegisterUDP(servers)
	ctx := filemanager.WithDefault(context.Background(), dir, dir, -1, -1)
	return box.Context(ctx, inbound.NewRegistry(), out, endpoint.NewRegistry(), servers,
		boxService.NewRegistry(), certificate.NewRegistry())
}

const routingOptions = `{"dns":{"servers":[{"type":"udp","server":"192.0.2.53"}]},"log":{"disabled":true},"experimental":{"clash_api":{"default_mode":"Rule"}},
"outbounds":[{"type":"direct","tag":"a"},{"type":"direct","tag":"b"},
{"type":"selector","tag":"choice","outbounds":["a","b"],"default":"a"}],
"route":{"rules":[{"clash_mode":"Global","outbound":"choice"},{"clash_mode":"Direct","outbound":"a"}],"final":"b"}}`

func routingRequest(policy string) string {
	return `{"options":` + routingOptions + `,"policy":` + policy + `}`
}

func TestRejectInvalidStartPolicy(t *testing.T) {
	ctx := routingContext(t.TempDir())
	valid := routingRequest(`{"mode":"global","selector":"choice","outbound":"a"}`)
	if _, err := decodeBoxConfig(ctx, valid); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		"{}", valid + "{}", strings.Replace(valid, "Global", "Other", 1),
		routingRequest(`{"mode":"unknown"}`), routingRequest(`{"mode":"rule","unknown":true}`),
		routingRequest(`{"mode":"global","selector":"choice"}`),
		routingRequest(`{"mode":"direct","selector":"choice","outbound":"a"}`),
		routingRequest(`{"mode":"global","selector":"a","outbound":"a"}`),
		routingRequest(`{"mode":"global","selector":"choice","outbound":"missing"}`),
	} {
		if _, err := decodeBoxConfig(ctx, bad); err == nil {
			t.Fatal("accepted an invalid startup request")
		}
	}
}

type observeTun struct {
	adapter.PlatformInterface
	onOpen func()
}

func (p observeTun) OpenInterface(*tun.Options, option.TunPlatformOptions) (tun.Tun, error) {
	p.onOpen()
	return nil, nil
}

func TestPolicyFailureDoesNotAcquireTun(t *testing.T) {
	platform := &routingPlatform{PlatformInterface: observeTun{onOpen: func() { t.Fatal("opened TUN before policy was ready") }}}
	if _, err := platform.OpenInterface(nil, option.TunPlatformOptions{}); err == nil {
		t.Fatal("missing mode manager must stop startup")
	}
}

// PreStart runs the pinned core's cache, mode, routing and outbound stages
// without acquiring a TUN. Reuse the directory as in a same-profile reload.
func TestStartupRouting(t *testing.T) {
	dir := t.TempDir()
	for _, tc := range []struct{ policy, restored, member, wantRoute string }{
		{`{"mode":"global","selector":"choice","outbound":"b"}`, "Rule", "b", "route(choice)"},
		{`{"mode":"direct"}`, "Global", "b", "route(a)"},
		{`{"mode":"rule"}`, "Direct", "b", ""},
		{`{"mode":"global"}`, "Rule", "b", "route(choice)"},
		{`{"mode":"global","selector":"choice","outbound":"a"}`, "Global", "a", "route(choice)"},
	} {
		ctx := routingContext(dir)
		cfg, err := decodeBoxConfig(ctx, routingRequest(tc.policy))
		if err != nil {
			t.Fatal(err)
		}
		instance, err := box.New(box.Options{Context: ctx, Options: *cfg.Options, PlatformLogWriter: quietWriter{}})
		if err != nil {
			t.Fatal(err)
		}
		if err := instance.PreStart(); err != nil {
			t.Fatal(err)
		}
		modes := service.PtrFromContext[clashmode.Manager](ctx)
		if modes.Mode() != tc.restored {
			t.Fatalf("cache setup: expected %s, got %s", tc.restored, modes.Mode())
		}
		opened := false
		device := observeTun{onOpen: func() {
			opened = true
			out, _ := instance.Outbound().Outbound("choice")
			if !strings.EqualFold(modes.Mode(), cfg.Policy.Mode) || out.(*group.Selector).Selected("tcp").Tag() != tc.member {
				t.Fatal("startup policy lost to cached mode or selection")
			}
			meta := &adapter.InboundContext{Network: "tcp", Destination: M.ParseSocksaddr("192.0.2.1:443")}
			var matched string
			for _, rule := range instance.Router().Rules() {
				meta.ResetRuleCache()
				if rule.Match(meta) {
					matched = rule.Action().String()
					break
				}
			}
			if matched != tc.wantRoute {
				t.Fatalf("mode %s matched %q, want %q", cfg.Policy.Mode, matched, tc.wantRoute)
			}
		}}
		platform := routingPlatform{device, cfg.Policy, modes, instance.Outbound()}
		if _, err := platform.OpenInterface(nil, option.TunPlatformOptions{}); err != nil || !opened {
			t.Fatalf("startup did not reach TUN: %v", err)
		}
		if err := instance.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
