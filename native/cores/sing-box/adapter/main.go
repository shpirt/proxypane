package main

/*
#include <net/if.h>
#include <stdint.h>
#include <stdlib.h>

// Native owns both callbacks. protect returns 0 only after the platform
// protect call has actually resolved for this fd; any other value fails the dial.
typedef int32_t (*pp_box_protect_fn)(int32_t fd);
typedef void (*pp_box_log_fn)(int32_t level, const char *message);

static pp_box_protect_fn pp_box_protect;
static pp_box_log_fn pp_box_log;

static void pp_box_set_callbacks(pp_box_protect_fn protect, pp_box_log_fn log) {
	pp_box_protect = protect;
	pp_box_log = log;
}
static int32_t pp_box_call_protect(int32_t fd) {
	return pp_box_protect ? pp_box_protect(fd) : -1;
}
static void pp_box_call_log(int32_t level, const char *message) {
	if (pp_box_log) pp_box_log(level, message);
}
*/
import "C"

import (
	"context"
	stdjson "encoding/json"
	"errors"
	"github.com/gofrs/uuid/v5"
	"github.com/sagernet/sing-box/common/trafficcontrol"
	"io"
	"net"
	"net/netip"
	"net/url"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	mDNS "github.com/miekg/dns"
	box "github.com/sagernet/sing-box"
	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/common/dialer"
	"github.com/sagernet/sing-box/common/urltest"
	constant "github.com/sagernet/sing-box/constant"
	"github.com/sagernet/sing-box/dns"
	"github.com/sagernet/sing-box/experimental/clashmode"
	"github.com/sagernet/sing-box/include"
	"github.com/sagernet/sing-box/log"
	"github.com/sagernet/sing-box/option"
	"github.com/sagernet/sing-box/protocol/group"
	tun "github.com/sagernet/sing-tun"
	E "github.com/sagernet/sing/common/exceptions"
	"github.com/sagernet/sing/common/json"
	"github.com/sagernet/sing/common/logger"
	M "github.com/sagernet/sing/common/metadata"
	N "github.com/sagernet/sing/common/network"
	"github.com/sagernet/sing/service"
	"github.com/sagernet/sing/service/filemanager"
)

// pp-box-8 ABI: one sing-box instance per process, started and closed from
// a Native worker thread, plus offline config validation, runtime group
// listing, selection, probing, clash_mode switching, network reset,
// protected HarmonyOS physical local DNS transport, and idle connection cleanup.

const (
	metricProtectCalls = iota
	metricProtectFailures
	metricTunOpened
	_ // reserved: legacy interface-name query count
	_ // reserved: legacy interface-name match count
	metricCount

	defaultProbeURL     = "https://www.gstatic.com/generate_204"
	defaultProbeTimeout = 5000
	maxGroupListLimit   = 32
	maxGroupListOffset  = 100000
	maxGroupMembers     = 1024
	maxProbeNodes       = 32
	maxProbeConcurrency = 8
	maxNodeIDBytes      = 256
	maxProbeURLBytes    = 256
	maxOutJsonBytes     = 220 * 1024
)

type runtimeBox struct {
	box             *box.Box
	connectionMu    sync.Mutex
	connectionPages [][]byte
	snapshotID      string
	samples         map[uuid.UUID]trafficSample
	traffic         *trafficcontrol.Manager
	history         *urltest.HistoryStorage
	clashMode       *clashmode.Manager
}

func (r *runtimeBox) Start() error { return r.box.Start() }

func (r *runtimeBox) Close() error {
	if r.history != nil {
		r.history.Close()
	}
	return r.box.Close()
}

var (
	owner   sessionOwner
	metrics [metricCount]atomic.Int64
)

func writeString(buffer *C.char, length C.int32_t, text string) bool {
	if buffer == nil || length <= 0 || len(text) >= int(length) {
		return false
	}
	out := unsafe.Slice((*byte)(unsafe.Pointer(buffer)), int(length))
	copy(out, text)
	out[len(text)] = 0
	return true
}

func writeError(buffer *C.char, length C.int32_t, err error) {
	if buffer == nil || length <= 0 {
		return
	}
	message := "error"
	if err != nil {
		message = err.Error()
	}
	if len(message) >= int(length) {
		message = message[:int(length)-1]
	}
	out := unsafe.Slice((*byte)(unsafe.Pointer(buffer)), int(length))
	copy(out, message)
	out[len(message)] = 0
}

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

func validateProbeURL(raw string) (string, bool) {
	if raw == "" {
		return defaultProbeURL, true
	}
	if len(raw) > maxProbeURLBytes {
		return "", false
	}
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c <= 0x20 || c == 0x7f {
			return "", false
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed == nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil || parsed.Fragment != "" {
		return "", false
	}
	return raw, true
}

func groupSelectedTag(grp adapter.OutboundGroup) string {
	if selected := grp.Selected("tcp"); selected != nil {
		return selected.Tag()
	}
	if selected := grp.Selected("udp"); selected != nil {
		return selected.Tag()
	}
	return ""
}

func resolveProbeTarget(om adapter.OutboundManager, tag string) (adapter.Outbound, string, bool) {
	visited := make(map[string]bool, 8)
	cur := tag
	for depth := 0; depth < 8; depth++ {
		if visited[cur] {
			return nil, "", false
		}
		visited[cur] = true
		out, loaded := om.Outbound(cur)
		if !loaded || out == nil {
			return nil, "", false
		}
		if grp, isGroup := out.(adapter.OutboundGroup); isGroup {
			next := groupSelectedTag(grp)
			if next == "" {
				return nil, "", false
			}
			cur = next
			continue
		}
		return out, cur, true
	}
	return nil, "", false
}

//export PpBoxSetCallbacks
func PpBoxSetCallbacks(protect C.pp_box_protect_fn, logFn C.pp_box_log_fn) {
	C.pp_box_set_callbacks(protect, logFn)
}

//export PpBoxMetric
func PpBoxMetric(kind C.int32_t) C.int64_t {
	if kind < 0 || int(kind) >= metricCount {
		return -1
	}
	return C.int64_t(metrics[kind].Load())
}

// PpBoxStart borrows tunFd (the platform keeps the original); OpenInterface
// duplicates it and sing-tun owns and closes only that duplicate.
//
//export PpBoxStart
func PpBoxStart(tunFd C.int32_t, config *C.char, workDir *C.char, errBuf *C.char, errLen C.int32_t) C.int32_t {
	if !owner.available() {
		writeError(errBuf, errLen, E.New("instance already running"))
		return -1
	}
	if tunFd < 0 || config == nil || workDir == nil {
		writeError(errBuf, errLen, E.New("invalid start arguments"))
		return -1
	}
	directory := C.GoString(workDir)
	platform := &platformInterface{tunFd: int(tunFd)}
	ctx := harmonyContext(directory)
	ctx = service.ContextWith[adapter.PlatformInterface](ctx, platform)
	history := urltest.NewHistoryStorage()
	ctx = service.ContextWithPtr(ctx, history)
	options, err := json.UnmarshalExtendedContext[option.Options](ctx, []byte(C.GoString(config)))
	if err != nil {
		writeError(errBuf, errLen, E.Cause(err, "decode config"))
		return -1
	}
	err = owner.start(func() (ownedBox, context.Context, context.CancelFunc, error) {
		boxCtx, cancel := context.WithCancel(ctx)
		// Keep a writer registered even when disabled. box.New also uses it to
		// enable traffic tracking and mode management. log.New handles disabled.
		writer := platformLogWriter{threshold: log.LevelInfo}
		if cfg := options.Log; cfg != nil && !cfg.Disabled && cfg.Level != "" {
			level, parseErr := log.ParseLevel(cfg.Level)
			if parseErr != nil {
				return nil, nil, cancel, E.Cause(parseErr, "parse log level")
			}
			writer.threshold = level
		}
		created, err := box.New(box.Options{Context: boxCtx, Options: options, PlatformLogWriter: writer})
		// Avoid putting a typed nil *box.Box into the ownership interface.
		if err != nil {
			return nil, nil, cancel, E.Cause(err, "create")
		}
		return &runtimeBox{
			box:       created,
			traffic:   service.PtrFromContext[trafficcontrol.Manager](boxCtx),
			history:   history,
			clashMode: service.PtrFromContext[clashmode.Manager](boxCtx),
		}, boxCtx, cancel, nil
	})
	if err != nil {
		writeError(errBuf, errLen, E.Cause(err, "start"))
		return -1
	}
	debug.FreeOSMemory()
	return 0
}

// PpBoxClose is idempotent only after confirmed cleanup. An uncertain owner
// remains failed until process teardown; repeated calls never claim success.
//
//export PpBoxClose
func PpBoxClose(errBuf *C.char, errLen C.int32_t) C.int32_t {
	if err := owner.close(); err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	debug.FreeOSMemory()
	return 0
}

type groupMemberDTO struct {
	ID      string `json:"id"`
	Type    string `json:"type"`
	DelayMs *int32 `json:"delayMs"`
}

type nodeGroupDTO struct {
	ID         string           `json:"id"`
	Type       string           `json:"type"`
	Selectable bool             `json:"selectable"`
	Selected   string           `json:"selected"`
	Members    []groupMemberDTO `json:"members"`
}

type groupsPageDTO struct {
	Version    int            `json:"version"`
	Total      int            `json:"total"`
	Offset     int            `json:"offset"`
	HasMore    bool           `json:"hasMore"`
	NextOffset int            `json:"nextOffset"`
	Groups     []nodeGroupDTO `json:"groups"`
}

// Each first page captures one immutable sample. A newer reader supersedes the old
// cursor, so a client can never combine records from different samples.
type connectionRequest struct {
	Action string `json:"action"`
	ID     string `json:"id"`
	Cursor string `json:"cursor"`
	Page   int    `json:"page"`
}

type connectionPage struct {
	Cursor  string               `json:"cursor"`
	Next    int                  `json:"next"`
	Records []stdjson.RawMessage `json:"records"`
}

type trafficSample struct {
	at               time.Time
	upload, download int64
}

func encodeConnection(m *trafficcontrol.TrackerMetadata, closed bool, current, previous trafficSample) ([]byte, error) {
	var ended *int64
	if closed {
		ms := m.ClosedAt.UnixMilli()
		ended = &ms
	}
	var upRate, downRate int64
	if elapsed := current.at.Sub(previous.at).Seconds(); !previous.at.IsZero() && elapsed > 0 {
		upRate = int64(float64(current.upload-previous.upload) / elapsed)
		downRate = int64(float64(current.download-previous.download) / elapsed)
	}
	info := &m.Metadata
	rule := ""
	if m.Rule != nil {
		rule = m.Rule.String()
	}
	return stdjson.Marshal(map[string]any{
		"id": m.ID.String(), "domain": info.Domain, "destination": info.Destination.String(),
		"source": info.Source.String(), "network": info.Network, "ipVersion": info.IPVersion,
		"protocol": info.Protocol, "inbound": info.Inbound, "inboundType": info.InboundType,
		"rule": rule, "outbound": m.Outbound, "outboundType": m.OutboundType,
		"chain": append([]string{}, m.Chain...), "uploadBytes": strconv.FormatInt(current.upload, 10),
		"downloadBytes": strconv.FormatInt(current.download, 10), "uploadRate": strconv.FormatInt(upRate, 10), "downloadRate": strconv.FormatInt(downRate, 10),
		"createdAtMs": m.CreatedAt.UnixMilli(), "closedAtMs": ended,
	})
}

func (rb *runtimeBox) connections(req connectionRequest) ([]byte, error) {
	rb.connectionMu.Lock()
	defer rb.connectionMu.Unlock()
	if rb.traffic == nil {
		return nil, E.New("unsupported")
	}
	switch req.Action {
	case "counts":
		active := rb.traffic.Connections()
		closed := rb.traffic.ClosedConnections()
		seen := make(map[uuid.UUID]struct{}, len(closed))
		for _, m := range closed {
			if m.OutboundType != constant.TypeDNS {
				seen[m.ID] = struct{}{}
			}
		}
		live := 0
		for _, m := range active {
			if _, ended := seen[m.ID]; !ended && m.OutboundType != constant.TypeDNS {
				live++
			}
		}
		return stdjson.Marshal(map[string]int{"active": live, "closed": len(seen), "all": live + len(seen)})
	case "list":
		if req.Page == 0 && req.Cursor == "" {
			token, err := uuid.NewV4()
			if err != nil {
				return nil, err
			}
			cursor := token.String()
			pages := [][]byte{}
			records := []stdjson.RawMessage{}
			size := 0
			flush := func(next int) error {
				data, err := stdjson.Marshal(connectionPage{cursor, next, records})
				if err != nil {
					return err
				}
				pages = append(pages, data)
				records = []stdjson.RawMessage{}
				size = 0
				return nil
			}
			active := rb.traffic.Connections()
			closed := rb.traffic.ClosedConnections()
			seen := make(map[uuid.UUID]bool, len(closed))
			now := time.Now()
			samples := make(map[uuid.UUID]trafficSample, len(active))
			add := func(m *trafficcontrol.TrackerMetadata, ended bool) error {
				if m.OutboundType == constant.TypeDNS {
					return nil
				}
				current := trafficSample{now, m.Upload.Load(), m.Download.Load()}
				var previous trafficSample
				if !ended {
					previous = rb.samples[m.ID]
					samples[m.ID] = current
				}
				data, err := encodeConnection(m, ended, current, previous)
				if err != nil {
					return err
				}
				if len(data) > maxOutJsonBytes-256 {
					return E.New("output_too_large")
				}
				if size+len(data)+1 > maxOutJsonBytes-256 || len(records) >= 128 {
					if err := flush(len(pages) + 1); err != nil {
						return err
					}
				}
				records = append(records, data)
				size += len(data) + 1
				return nil
			}
			for _, m := range closed {
				seen[m.ID] = true
				if err := add(m, true); err != nil {
					return nil, err
				}
			}
			for _, m := range active {
				if !seen[m.ID] {
					if err := add(m, false); err != nil {
						return nil, err
					}
				}
			}
			if err := flush(-1); err != nil {
				return nil, err
			}
			rb.samples = samples
			rb.connectionPages = pages
			rb.snapshotID = cursor
		} else if req.Cursor != rb.snapshotID || req.Page <= 0 {
			return nil, E.New("invalid_cursor")
		}
		if req.Page < 0 || req.Page >= len(rb.connectionPages) {
			return nil, E.New("invalid_cursor")
		}
		page := rb.connectionPages[req.Page]
		if req.Page == len(rb.connectionPages)-1 {
			rb.connectionPages = nil
		}
		return page, nil
	case "close":
		id, err := uuid.FromString(req.ID)
		if err != nil {
			return nil, E.New("invalid_argument")
		}
		t := rb.traffic.Connection(id)
		if t == nil {
			return nil, E.New("connection_not_found")
		}
		if err := t.Close(); err != nil {
			return nil, err
		}
	case "close_all":
		rb.traffic.CloseAllConnections()
	case "clear_closed":
		rb.traffic.Clear()
	default:
		return nil, E.New("invalid_argument")
	}
	rb.connectionPages = nil
	return []byte("{}"), nil
}

//export PpBoxConnections
func PpBoxConnections(reqJson *C.char, outBuf *C.char, outLen C.int32_t, errBuf *C.char, errLen C.int32_t) C.int32_t {
	var req connectionRequest
	if reqJson == nil || outBuf == nil || stdjson.Unmarshal([]byte(C.GoString(reqJson)), &req) != nil {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	err := owner.withRunning(func(b ownedBox, _ context.Context) error {
		rb, ok := b.(*runtimeBox)
		if !ok {
			return ErrNotRunning
		}
		data, err := rb.connections(req)
		if err != nil {
			return err
		}
		if !writeString(outBuf, outLen, string(data)) {
			return E.New("output_too_large")
		}
		return nil
	})
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	return 0
}

//export PpBoxListGroups
func PpBoxListGroups(offset C.int32_t, limit C.int32_t, outBuf *C.char, outLen C.int32_t, errBuf *C.char, errLen C.int32_t) C.int32_t {
	if offset < 0 || offset > maxGroupListOffset || limit < 1 || limit > maxGroupListLimit || outBuf == nil || outLen < 128 {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	var encoded []byte
	err := owner.withRunning(func(b ownedBox, _ context.Context) error {
		rb, ok := b.(*runtimeBox)
		if !ok || rb == nil || rb.box == nil {
			return ErrNotRunning
		}
		om := rb.box.Outbound()
		var allGroups []adapter.OutboundGroup
		for _, out := range om.Outbounds() {
			if grp, isGroup := out.(adapter.OutboundGroup); isGroup && grp.Tag() != "" {
				allGroups = append(allGroups, grp)
			}
		}
		total := len(allGroups)
		start := int(offset)
		if start > total {
			start = total
		}
		end := start + int(limit)
		if end > total {
			end = total
		}
		pageGroups := make([]nodeGroupDTO, 0, end-start)
		for _, grp := range allGroups[start:end] {
			allTags := grp.All()
			if len(allTags) > maxGroupMembers {
				return E.New("group_too_large")
			}
			_, selectable := grp.(*group.Selector)
			members := make([]groupMemberDTO, 0, len(allTags))
			for _, tag := range allTags {
				mType := "unknown"
				mOut, loaded := om.Outbound(tag)
				if loaded && mOut != nil {
					mType = mOut.Type()
				}
				var delayPtr *int32
				if rb.history != nil {
					hist := rb.history.LoadURLTestHistory(tag)
					if hist == nil && mOut != nil {
						if subGrp, isSub := mOut.(adapter.OutboundGroup); isSub {
							if nowTag := groupSelectedTag(subGrp); nowTag != "" {
								hist = rb.history.LoadURLTestHistory(nowTag)
							}
						}
					}
					if hist != nil && hist.Delay > 0 {
						d := int32(hist.Delay)
						delayPtr = &d
					}
				}
				members = append(members, groupMemberDTO{
					ID:      tag,
					Type:    mType,
					DelayMs: delayPtr,
				})
			}
			pageGroups = append(pageGroups, nodeGroupDTO{
				ID:         grp.Tag(),
				Type:       grp.Type(),
				Selectable: selectable,
				Selected:   groupSelectedTag(grp),
				Members:    members,
			})
		}
		maxBytes := int(outLen) - 1
		if maxBytes > maxOutJsonBytes {
			maxBytes = maxOutJsonBytes
		}
		for {
			page := groupsPageDTO{
				Version:    1,
				Total:      total,
				Offset:     start,
				HasMore:    start+len(pageGroups) < total,
				NextOffset: start + len(pageGroups),
				Groups:     pageGroups,
			}
			data, err := stdjson.Marshal(page)
			if err != nil {
				return err
			}
			if len(data) <= maxBytes {
				encoded = data
				return nil
			}
			if len(pageGroups) <= 1 {
				return E.New("output_too_large")
			}
			pageGroups = pageGroups[:len(pageGroups)-1]
		}
	})
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	if !writeString(outBuf, outLen, string(encoded)) {
		writeError(errBuf, errLen, E.New("output_too_large"))
		return -1
	}
	return 0
}

//export PpBoxSelectNode
func PpBoxSelectNode(groupId *C.char, nodeId *C.char, errBuf *C.char, errLen C.int32_t) C.int32_t {
	if groupId == nil || nodeId == nil {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	gid := C.GoString(groupId)
	nid := C.GoString(nodeId)
	if !validTag(gid) || !validTag(nid) {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	err := owner.withRunning(func(b ownedBox, _ context.Context) error {
		rb, ok := b.(*runtimeBox)
		if !ok || rb == nil || rb.box == nil {
			return ErrNotRunning
		}
		out, loaded := rb.box.Outbound().Outbound(gid)
		if !loaded || out == nil {
			return E.New("group_not_found")
		}
		sel, ok := out.(*group.Selector)
		if !ok {
			return E.New("group_not_selectable")
		}
		if !sel.SelectOutbound(nid) {
			return E.New("node_not_found")
		}
		return nil
	})
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	return 0
}

type probeRequestDTO struct {
	NodeIDs   []string `json:"nodeIds"`
	URL       string   `json:"url"`
	TimeoutMs int      `json:"timeoutMs"`
}

type probeResultDTO struct {
	ID        string `json:"id"`
	OK        bool   `json:"ok"`
	DelayMs   *int32 `json:"delayMs"`
	ErrorCode string `json:"errorCode,omitempty"`
}

type probeResponseDTO struct {
	Version int              `json:"version"`
	Results []probeResultDTO `json:"results"`
}

//export PpBoxProbe
func PpBoxProbe(reqJson *C.char, outBuf *C.char, outLen C.int32_t, errBuf *C.char, errLen C.int32_t) C.int32_t {
	if reqJson == nil || outBuf == nil || outLen < 128 {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	var req probeRequestDTO
	dec := stdjson.NewDecoder(strings.NewReader(C.GoString(reqJson)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	if len(req.NodeIDs) == 0 || len(req.NodeIDs) > maxProbeNodes {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	timeoutMs := req.TimeoutMs
	if timeoutMs == 0 {
		timeoutMs = defaultProbeTimeout
	}
	if timeoutMs < 500 || timeoutMs > 8000 {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	probeURL, ok := validateProbeURL(req.URL)
	if !ok {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	uniqueIDs := make([]string, 0, len(req.NodeIDs))
	seen := make(map[string]bool, len(req.NodeIDs))
	for _, id := range req.NodeIDs {
		if !validTag(id) {
			writeError(errBuf, errLen, E.New("invalid_argument"))
			return -1
		}
		if !seen[id] {
			seen[id] = true
			uniqueIDs = append(uniqueIDs, id)
		}
	}

	var encoded []byte
	err := owner.withRunning(func(b ownedBox, opCtx context.Context) error {
		rb, ok := b.(*runtimeBox)
		if !ok || rb == nil || rb.box == nil {
			return ErrNotRunning
		}
		om := rb.box.Outbound()
		overallMs := timeoutMs * 2
		if overallMs < timeoutMs+1000 {
			overallMs = timeoutMs + 1000
		}
		if overallMs > 15000 {
			overallMs = 15000
		}
		overallCtx, overallCancel := context.WithTimeout(opCtx, time.Duration(overallMs)*time.Millisecond)
		defer overallCancel()

		results := make([]probeResultDTO, len(uniqueIDs))
		sem := make(chan struct{}, maxProbeConcurrency)
		var wg sync.WaitGroup

		for i, id := range uniqueIDs {
			target, realTag, resolved := resolveProbeTarget(om, id)
			if !resolved {
				results[i] = probeResultDTO{ID: id, OK: false, ErrorCode: "not_found"}
				continue
			}
			if target.Type() == "block" || target.Type() == "dns" {
				results[i] = probeResultDTO{ID: id, OK: false, ErrorCode: "unsupported_outbound"}
				continue
			}
			wg.Add(1)
			go func(idx int, nodeID string, detour adapter.Outbound, targetTag string) {
				defer wg.Done()
				select {
				case sem <- struct{}{}:
				case <-overallCtx.Done():
					code := "timeout"
					if opCtx.Err() != nil {
						code = "cancelled"
					}
					results[idx] = probeResultDTO{ID: nodeID, OK: false, ErrorCode: code}
					return
				}
				defer func() { <-sem }()

				nodeCtx, nodeCancel := context.WithTimeout(overallCtx, time.Duration(timeoutMs)*time.Millisecond)
				defer nodeCancel()

				delay, probeErr := urltest.URLTest(nodeCtx, probeURL, detour)
				if probeErr != nil {
					if rb.history != nil {
						rb.history.DeleteURLTestHistory(targetTag)
					}
					code := "probe_failed"
					if opCtx.Err() != nil || errors.Is(probeErr, context.Canceled) {
						code = "cancelled"
					} else if errors.Is(probeErr, context.DeadlineExceeded) || nodeCtx.Err() != nil {
						code = "timeout"
					}
					results[idx] = probeResultDTO{ID: nodeID, OK: false, ErrorCode: code}
					return
				}
				if delay < 1 {
					delay = 1
				}
				if rb.history != nil {
					rb.history.StoreURLTestHistory(targetTag, &adapter.URLTestHistory{
						Time:  time.Now(),
						Delay: delay,
					})
				}
				d := int32(delay)
				results[idx] = probeResultDTO{ID: nodeID, OK: true, DelayMs: &d}
			}(i, id, target, realTag)
		}
		wg.Wait()
		if opCtx.Err() != nil {
			return E.New("cancelled")
		}
		data, err := stdjson.Marshal(probeResponseDTO{
			Version: 1,
			Results: results,
		})
		if err != nil {
			return err
		}
		maxBytes := int(outLen) - 1
		if maxBytes > maxOutJsonBytes {
			maxBytes = maxOutJsonBytes
		}
		if len(data) > maxBytes {
			return E.New("output_too_large")
		}
		encoded = data
		return nil
	})
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	if !writeString(outBuf, outLen, string(encoded)) {
		writeError(errBuf, errLen, E.New("output_too_large"))
		return -1
	}
	return 0
}

type checkPlatformInterface struct {
	platformInterface
}

func (*checkPlatformInterface) UsePlatformInterface() bool { return false }

func (*checkPlatformInterface) AutoDetectInterfaceControl(int) error { return os.ErrInvalid }

//export PpBoxCheckConfig
func PpBoxCheckConfig(config *C.char, workDir *C.char, errBuf *C.char, errLen C.int32_t) C.int32_t {
	if config == nil || workDir == nil {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	cfg := C.GoString(config)
	dir := C.GoString(workDir)
	if len(cfg) == 0 || len(cfg) > 1024*1024 || len(dir) == 0 {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	ctx := harmonyContext(dir)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	ctx = service.ContextWith[adapter.PlatformInterface](ctx, &checkPlatformInterface{})
	options, err := json.UnmarshalExtendedContext[option.Options](ctx, []byte(cfg))
	if err != nil {
		writeError(errBuf, errLen, E.Cause(err, "decode config"))
		return -1
	}
	created, err := box.New(box.Options{Context: ctx, Options: options})
	if err != nil {
		writeError(errBuf, errLen, E.Cause(err, "check config"))
		return -1
	}
	_ = created.Close()
	debug.FreeOSMemory()
	return 0
}

func interfaceIndex(name string) int {
	cName := C.CString(name)
	defer C.free(unsafe.Pointer(cName))
	return int(C.if_nametoindex(cName))
}

//export PpBoxUpdateNetwork
func PpBoxUpdateNetwork(snapshotJson *C.char, errBuf *C.char, errLen C.int32_t) C.int32_t {
	next, err := parseNetwork(C.GoString(snapshotJson), interfaceIndex)
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	// Seed before the first start. An in-process reload inherits the same
	// immutable snapshot. Never publish into a starting or closing box.
	owner.mu.Lock()
	if owner.availableLocked() {
		latestNetwork.Store(next)
		owner.mu.Unlock()
		return 0
	}
	owner.mu.Unlock()
	err = owner.withRunning(func(b ownedBox, _ context.Context) error {
		rb, ok := b.(*runtimeBox)
		if !ok || rb == nil || rb.box == nil || rb.box.Network() == nil {
			return ErrNotRunning
		}
		return updateNetwork(rb.box.Network(), next)
	})
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	return 0
}

type harmonyLocalTransport struct {
	dns.TransportAdapter
	dialer N.Dialer
}

var (
	_ adapter.DNSTransport                = (*harmonyLocalTransport)(nil)
	_ adapter.DNSTransportWithEnvironment = (*harmonyLocalTransport)(nil)
)

func newHarmonyLocalTransport(ctx context.Context, _ log.ContextLogger, tag string, options option.LocalDNSServerOptions) (adapter.DNSTransport, error) {
	transportDialer, err := dns.NewLocalDialer(ctx, options)
	if err != nil {
		return nil, err
	}
	return &harmonyLocalTransport{
		TransportAdapter: dns.NewTransportAdapterWithLocalOptions(constant.DNSTypeLocal, tag, options),
		dialer:           transportDialer,
	}, nil
}

func (t *harmonyLocalTransport) Start(stage adapter.StartStage, _ *adapter.Scope) error {
	if stage != adapter.StartStateStart {
		return nil
	}
	return dialer.InitializeDetour(t.dialer)
}

func (t *harmonyLocalTransport) Reset() {}

func (t *harmonyLocalTransport) Environment() []string {
	servers := currentNetwork().servers
	if len(servers) == 0 {
		return nil
	}
	out := make([]string, 0, len(servers))
	for _, ap := range servers {
		out = append(out, ap.Addr().String())
	}
	return out
}

func (t *harmonyLocalTransport) exchangeServer(ctx context.Context, server netip.AddrPort, payload []byte, queryID uint16) (*mDNS.Msg, error) {
	attemptCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	rawResp, err := exchangeDnsWithTcpFallback(
		attemptCtx,
		func(c context.Context) (net.Conn, error) {
			return t.dialer.DialContext(c, N.NetworkUDP, M.SocksaddrFromNetIP(server))
		},
		func(c context.Context) (net.Conn, error) {
			return t.dialer.DialContext(c, N.NetworkTCP, M.SocksaddrFromNetIP(server))
		},
		payload,
		queryID,
	)
	if err != nil {
		return nil, err
	}
	var resp mDNS.Msg
	if err = resp.Unpack(rawResp); err != nil {
		return nil, err
	}
	if resp.Id != queryID {
		return nil, E.New("local dns: mismatched response id")
	}
	if resp.Truncated {
		return nil, E.New("local dns: response still truncated")
	}
	return &resp, nil
}

func (t *harmonyLocalTransport) Exchange(ctx context.Context, message *mDNS.Msg) (*mDNS.Msg, error) {
	servers := currentNetwork().servers
	if len(servers) == 0 {
		return nil, E.New("local dns: no physical network dns servers available")
	}
	payload, err := message.Copy().Pack()
	if err != nil {
		return nil, err
	}
	return exchangeDnsServers(ctx, len(servers), func(i int) (*mDNS.Msg, error) {
		return t.exchangeServer(ctx, servers[i], payload, message.Id)
	})
}

func (t *harmonyLocalTransport) ExchangeAsync(ctx context.Context, message *mDNS.Msg, callback func(response *mDNS.Msg, err error)) {
	go func() {
		callback(t.Exchange(ctx, message))
	}()
}

func harmonyContext(directory string) context.Context {
	dnsRegistry := include.DNSTransportRegistry()
	dns.RegisterTransport[option.LocalDNSServerOptions](dnsRegistry, constant.DNSTypeLocal, newHarmonyLocalTransport)
	ctx := filemanager.WithDefault(context.Background(), directory, directory, os.Getuid(), os.Getgid())
	return box.Context(
		ctx,
		include.InboundRegistry(),
		include.OutboundRegistry(),
		include.EndpointRegistry(),
		dnsRegistry,
		include.ServiceRegistry(),
		include.CertificateProviderRegistry(),
	)
}

type clashModeDTO struct {
	Version int      `json:"version"`
	Current string   `json:"current"`
	Modes   []string `json:"modes"`
}

//export PpBoxGetMode
func PpBoxGetMode(outBuf *C.char, outLen C.int32_t, errBuf *C.char, errLen C.int32_t) C.int32_t {
	if outBuf == nil || outLen < 64 {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	var encoded []byte
	err := owner.withRunning(func(b ownedBox, _ context.Context) error {
		rb, ok := b.(*runtimeBox)
		if !ok || rb == nil || rb.box == nil {
			return ErrNotRunning
		}
		if rb.clashMode == nil {
			return E.New("mode_unavailable")
		}
		modes := rb.clashMode.ModeList()
		if modes == nil {
			modes = []string{}
		}
		dto := clashModeDTO{
			Version: 1,
			Current: rb.clashMode.Mode(),
			Modes:   modes,
		}
		data, err := stdjson.Marshal(dto)
		if err != nil {
			return err
		}
		if len(data) >= int(outLen) {
			return E.New("output_too_large")
		}
		encoded = data
		return nil
	})
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	if !writeString(outBuf, outLen, string(encoded)) {
		writeError(errBuf, errLen, E.New("output_too_large"))
		return -1
	}
	return 0
}

//export PpBoxSetMode
func PpBoxSetMode(mode *C.char, errBuf *C.char, errLen C.int32_t) C.int32_t {
	if mode == nil {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	req := C.GoString(mode)
	if !validTag(req) {
		writeError(errBuf, errLen, E.New("invalid_argument"))
		return -1
	}
	err := owner.withRunning(func(b ownedBox, _ context.Context) error {
		rb, ok := b.(*runtimeBox)
		if !ok || rb == nil || rb.box == nil {
			return ErrNotRunning
		}
		if rb.clashMode == nil {
			return E.New("mode_unavailable")
		}
		matched := ""
		for _, candidate := range rb.clashMode.ModeList() {
			if strings.EqualFold(candidate, req) {
				matched = candidate
				break
			}
		}
		if matched == "" {
			return E.New("mode_not_found")
		}
		rb.clashMode.SetMode(matched)
		return nil
	})
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	return 0
}

//export PpBoxCloseIdleConnections
func PpBoxCloseIdleConnections(errBuf *C.char, errLen C.int32_t) C.int32_t {
	err := owner.withRunning(func(b ownedBox, _ context.Context) error {
		rb, ok := b.(*runtimeBox)
		if !ok || rb == nil || rb.box == nil {
			return ErrNotRunning
		}
		rb.box.CloseIdleConnections()
		return nil
	})
	if err != nil {
		writeError(errBuf, errLen, err)
		return -1
	}
	return 0
}

type platformLogWriter struct {
	threshold log.Level
}

func (w platformLogWriter) WriteMessage(level log.Level, message string) {
	// sing-box delivers platform messages even above its console threshold.
	if level > w.threshold {
		return
	}
	text := C.CString(message)
	C.pp_box_call_log(C.int32_t(level), text)
	C.free(unsafe.Pointer(text))
}

var _ adapter.PlatformInterface = (*platformInterface)(nil)

type platformInterface struct {
	tunFd     int
	myAddress []netip.Addr
}

func (p *platformInterface) Initialize(adapter.NetworkManager) error { return nil }

func (p *platformInterface) UsePlatformAutoDetectInterfaceControl() bool { return true }

// Called from the dialer's Control hook before connect; blocks this Go
// goroutine until Native reports the platform protect result.
func (p *platformInterface) AutoDetectInterfaceControl(fd int) error {
	metrics[metricProtectCalls].Add(1)
	if result := C.pp_box_call_protect(C.int32_t(fd)); result != 0 {
		metrics[metricProtectFailures].Add(1)
		return E.New("platform protect failed: ", int32(result))
	}
	return nil
}

func (p *platformInterface) UsePlatformInterface() bool { return true }

func (p *platformInterface) OpenInterface(options *tun.Options, _ option.TunPlatformOptions) (tun.Tun, error) {
	device, err := openHarmonyTun(p.tunFd)
	if err != nil {
		return nil, err
	}
	options.Name = harmonyTunName
	if options.InterfaceMonitor != nil {
		options.InterfaceMonitor.RegisterMyInterface(options.Name)
	}
	for _, prefix := range options.Inet4Address {
		p.myAddress = append(p.myAddress, prefix.Addr())
	}
	metrics[metricTunOpened].Add(1)
	return device, nil
}

func (p *platformInterface) ProcessPlatformOptions(option.TunPlatformOptions) error { return nil }

func (p *platformInterface) UsePlatformDefaultInterfaceMonitor() bool { return true }

func (p *platformInterface) CreateDefaultInterfaceMonitor(logger.Logger) tun.DefaultInterfaceMonitor {
	return &harmonyMonitor{}
}

func (p *platformInterface) UsePlatformNetworkInterfaces() bool { return false }

func (p *platformInterface) NetworkInterfaces() ([]adapter.NetworkInterface, error) {
	return nil, os.ErrInvalid
}

// Harmony uses the system TUN plan, which excludes loopback_address in both check and runtime.
func (p *platformInterface) UnderAppStore() bool                      { return false }
func (p *platformInterface) UnderNetworkExtension() bool              { return false }
func (p *platformInterface) NetworkExtensionIncludeAllNetworks() bool { return false }
func (p *platformInterface) ClearDNSCache()                           {}
func (p *platformInterface) RequestPermissionForWIFIState() error     { return nil }
func (p *platformInterface) ReadWIFIState(context.Context) adapter.WIFIState {
	return adapter.WIFIState{}
}
func (p *platformInterface) UsePlatformConnectionOwnerFinder() bool { return false }
func (p *platformInterface) FindConnectionOwner(*adapter.FindConnectionOwnerRequest) (*adapter.ConnectionOwner, error) {
	return nil, os.ErrInvalid
}
func (p *platformInterface) UsePlatformWIFIMonitor() bool                 { return false }
func (p *platformInterface) UsePlatformNotification() bool                { return false }
func (p *platformInterface) SendNotification(*adapter.Notification) error { return os.ErrInvalid }
func (p *platformInterface) CancelNotification(string, int32) error       { return os.ErrInvalid }
func (p *platformInterface) MyInterfaceAddress() []netip.Addr             { return p.myAddress }
func (p *platformInterface) UsePlatformNeighborResolver() bool            { return false }
func (p *platformInterface) StartNeighborMonitor(adapter.NeighborUpdateListener) error {
	return os.ErrInvalid
}
func (p *platformInterface) CloseNeighborMonitor(adapter.NeighborUpdateListener) error { return nil }
func (p *platformInterface) UsePlatformShell() bool                                    { return false }
func (p *platformInterface) CheckPlatformShell() error                                 { return os.ErrInvalid }
func (p *platformInterface) OpenShellSession(*adapter.PlatformUser, string, []string, string, int32, int32) (adapter.ShellSession, error) {
	return nil, os.ErrInvalid
}
func (p *platformInterface) LookupUser(string) (*adapter.PlatformUser, error) {
	return nil, os.ErrInvalid
}
func (p *platformInterface) LookupSFTPServer() (string, error)     { return "", os.ErrInvalid }
func (p *platformInterface) ReadSystemSSHHostKey() ([]byte, error) { return nil, os.ErrInvalid }
func (p *platformInterface) TailscaleHostname() string             { return "" }
func (p *platformInterface) UsePlatformBridge() bool               { return false }
func (p *platformInterface) CreateBridge(adapter.BridgeOptions) (adapter.BridgeSession, error) {
	return nil, os.ErrInvalid
}

func main() {}
