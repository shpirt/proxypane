package main

import (
	"context"
	"errors"
	"io"
	"slices"
	"strings"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/experimental/clashmode"
	"github.com/sagernet/sing-box/option"
	"github.com/sagernet/sing-box/protocol/group"
	tun "github.com/sagernet/sing-tun"
	"github.com/sagernet/sing/common/json"
)

const maxNodeIDBytes = 256

func validTag(tag string) bool {
	if len(tag) == 0 || len(tag) > maxNodeIDBytes {
		return false
	}
	for i := 0; i < len(tag); i++ {
		if tag[i] < 0x20 || tag[i] == 0x7f {
			return false
		}
	}
	return true
}

// The app owns the requested mode. sing-box's default_mode also contributes
// to ModeList and may need to stay "Rule" even when starting in Global.
type startPolicy struct {
	Mode     string `json:"mode"`
	Selector string `json:"selector"`
	Outbound string `json:"outbound"`
}

type boxConfig struct {
	Options *option.Options `json:"options"`
	Policy  startPolicy     `json:"policy"`
}

// Both reload preflight and start decode the same immutable request. Check
// explicit choices before a reload can release the previous box.
func decodeBoxConfig(ctx context.Context, raw string) (*boxConfig, error) {
	var cfg boxConfig
	decoder := json.NewDecoderContext(ctx, strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&cfg); err != nil {
		return nil, err
	}
	if decoder.Decode(new(any)) != io.EOF || cfg.Options == nil {
		return nil, errors.New("invalid_argument")
	}
	p := cfg.Policy
	if p.Mode != "rule" && p.Mode != "global" && p.Mode != "direct" {
		return nil, errors.New("invalid_argument")
	}
	defaultMode := "Rule"
	if exp := cfg.Options.Experimental; exp != nil && exp.ClashAPI != nil && exp.ClashAPI.DefaultMode != "" {
		defaultMode = exp.ClashAPI.DefaultMode
	}
	if !strings.EqualFold(p.Mode, defaultMode) && !slices.ContainsFunc(clashmode.CalculateModeList(*cfg.Options),
		func(s string) bool { return strings.EqualFold(s, p.Mode) }) {
		return nil, errors.New("mode_not_found")
	}
	if p.Selector == "" && p.Outbound == "" {
		return &cfg, nil
	}
	if p.Mode != "global" || !validTag(p.Selector) || !validTag(p.Outbound) {
		return nil, errors.New("invalid_argument")
	}
	for _, out := range cfg.Options.Outbounds {
		if out.Tag == p.Selector {
			if selector, ok := out.Options.(*option.SelectorOutboundOptions); ok && slices.Contains(selector.Outbounds, p.Outbound) {
				return &cfg, nil
			}
			break
		}
	}
	return nil, errors.New("node_not_found")
}

func selectNode(outbounds adapter.OutboundManager, groupID, nodeID string) error {
	out, loaded := outbounds.Outbound(groupID)
	if !loaded || out == nil {
		return errors.New("group_not_found")
	}
	sel, ok := out.(*group.Selector)
	if !ok {
		return errors.New("group_not_selectable")
	}
	if !sel.SelectOutbound(nodeID) {
		return errors.New("node_not_found")
	}
	return nil
}

func setMode(manager *clashmode.Manager, mode string) error {
	if manager == nil {
		return errors.New("mode_unavailable")
	}
	for _, candidate := range manager.ModeList() {
		if strings.EqualFold(candidate, mode) {
			manager.SetMode(candidate)
			return nil
		}
	}
	return errors.New("mode_not_found")
}

// The core restores caches before opening the inbound. Apply this instance's
// intent at that boundary, before the platform duplicates or exposes its TUN.
// An unspecified selector must retain the user's cached member.
type routingPlatform struct {
	adapter.PlatformInterface
	policy    startPolicy
	modes     *clashmode.Manager
	outbounds adapter.OutboundManager
}

func (p *routingPlatform) OpenInterface(options *tun.Options, platform option.TunPlatformOptions) (tun.Tun, error) {
	if p.policy.Selector != "" {
		if err := selectNode(p.outbounds, p.policy.Selector, p.policy.Outbound); err != nil {
			return nil, err
		}
	}
	if err := setMode(p.modes, p.policy.Mode); err != nil {
		return nil, err
	}
	return p.PlatformInterface.OpenInterface(options, platform)
}
