import {
  ConnectionCounts, ConnectionArgs, ConnectionPage, CONTROL_PROTOCOL, ControlEvent, ControlRequest, ControlResponse, diagnosticCode, GroupsArgs, GroupsPage,
  idleSession, LogMode, LogPage, MAX_RESPONSE_BYTES, ModeState, parseRequest, ProbeArgs, ProbePage, SelectNodeArgs,
  ProcessEventKind, ServicePhase, ServiceSnapshot, SessionPolicy, SetModeArgs, SubscribeArgs, TrafficSnapshot, utf8Length, validNodeId
} from '@proxypane/contract';
import { ExtensionExit, ExtensionSession } from './ExtensionSession';

type ClientPhase = 'pending' | 'verified' | 'closing';

/** The native AF_UNIX control server (native/bridge/control) as seen by the protocol layer. The
 * engine checks the peer uid, frames, bounds output and applies backpressure; events arrive on
 * the Extension's ArkTS thread: accepted | frame | closed | rejected.
 */
export interface ControlEndpoint {
  /** Throws when the endpoint cannot be opened. */
  open(onEvent: (kind: string, client: number, data: string) => void): void;
  /** False when the client is gone or its output bound was exceeded (the engine then closes it). */
  send(client: number, frame: string): boolean;
  /** Closes after flushing queued output (bounded by the engine); a 'closed' event follows. */
  close(client: number, reason: string): boolean;
  /** Closes every connection and the listener and unlinks the endpoint; no events afterwards. */
  stop(): Promise<void>;
}

/** Creates the process's only session, wired to its resources; called at most once. */
export interface SessionFactory {
  create(exit: ExtensionExit): ExtensionSession;
  /** Diagnostic code of the first failed preparation or start stage ('' when none). */
  failureReason(): string;
  logMode?(): LogMode | undefined;
}

export interface HostOptions {
  /** Fresh per process (UUID); requests with another epoch are refused. */
  epoch: string;
  /** Build revision; hello with a different one is refused (ADR 0007, item 2). */
  revision: string;
  /** Ends the Extension when no start arrives in time (ADR 0007, item 1). */
  idleMs: number;
  /** Upper bound for flushing replies and closing clients before the Extension ends. */
  flushMs: number;
}

export interface TrafficCounters {
  rxBytes: string;
  txBytes: string;
}

export interface TrafficSampler {
  sample(): Promise<TrafficCounters | undefined>;
}

export interface LogSource {
  pull(afterSeq: number, limit: number): LogPage;
}

export interface RuntimeNodeControl {
  listGroups(offset: number, limit: number): Promise<GroupsPage>;
  selectNode(groupId: string, nodeId: string): Promise<void>;
  connectionCounts(): Promise<ConnectionCounts>;
  connections(args: ConnectionArgs): Promise<ConnectionPage | undefined>;
  probe(args: ProbeArgs): Promise<ProbePage>;
}

export interface RuntimeModeControl {
  getMode(): Promise<ModeState>;
  setMode(mode: string): Promise<void>;
}

export interface NetworkMonitor {
  /** Signal distinct network changes (including DNS). DNS delivery may also replay unchanged snapshots. */
  start(onNetworkChange: () => void, onDnsChange?: (servers: string[]) => void): void;
  stop(): void;
  snapshotDns?(): string[];
}

export interface ScreenMonitor {
  start(onScreenOff: () => void): void;
  stop(): void;
}

export interface HostPorts {
  record?: (kind: ProcessEventKind) => void;
  tunnelState?: () => string;
  traffic?: TrafficSampler;
  logs?: LogSource;
  nodes?: RuntimeNodeControl;
  mode?: RuntimeModeControl;
  network?: NetworkMonitor;
  screen?: ScreenMonitor;
  resetNetwork?: () => Promise<void>;
  setLocalDns?: (servers: string[]) => Promise<void>;
  closeIdleConnections?: () => Promise<void>;
  globalSelectorTag?: (scope: 'shared' | 'any') => string;
  trafficIntervalMs?: number;
  networkResetDebounceMs?: number;
  clock?: () => number;
}

interface ReloadContext {
  operationId: string;
  discoveredMember?: string;
}

type HostExit = 'endpoint_failed' | 'idle' | 'released' | 'start_refused' | 'stopped_waiting';
type HostEvent = 'control endpoint open' | 'control endpoint failed to open' | 'idle bound reached without start' |
  'idle connection cleanup ok' | 'idle connection cleanup failed' |
  'control connection rejected' | 'network reset ok' | 'network reset failed' | 'local dns updated' |
  'local dns update failed' | 'control handler failed' | 'state event flush failed' |
  'platform stop of the extension failed' | 'control endpoint stop failed' | HostExit;

export type HostLog = (event: HostEvent, level: 'info' | 'warn', count?: number) => void;

const MAX_CLIENTS_TRACKED = 16;
const MAX_CLIENT_ASYNC_IN_FLIGHT = 4;
const MAX_ASYNC_IN_FLIGHT = 8;
const DEFAULT_TRAFFIC_INTERVAL_MS = 1000;

function emptyLogs(): LogPage {
  return { nextSeq: 0, dropped: 0, entries: [] };
}

function parseCounter(value: string): bigint {
  return /^(0|[1-9][0-9]{0,19})$/.test(value) ? BigInt(value) : 0n;
}

/** The VPN Extension's host: serves the control protocol, creates the process's single session on
 * the first start, pushes coalesced state events and ~1 Hz traffic samples to subscribers, serves
 * cursor-based log pulls, and ends the Extension when that session is released, when no start
 * arrives before the idle bound, or when a stop arrives before any start.
 */
export class ExtensionHost {
  private phase: ServicePhase = 'waiting';
  private session: ExtensionSession | undefined;
  private readonly clients: Map<number, ClientPhase> = new Map<number, ClientPhase>();
  private subscribers: Map<number, SubscribeArgs> = new Map<number, SubscribeArgs>();
  private idleTimer: number | undefined;
  // One service epoch owns one log sequence. Keep the display boundary across UI restarts.
  private clearedThrough: number = 0;
  private inFlight: number = 0;
  private clientInFlight: Map<number, number> = new Map<number, number>();
  private asyncInFlight: number = 0;
  private settledWaiters: (() => void)[] = [];
  private ending: Promise<void> | undefined;
  private lastTunnelEvent: ProcessEventKind | undefined = undefined;
  private lastCleanupEvent: ProcessEventKind | undefined = undefined;
  private tunnelConfirmation: number | undefined = undefined;
  private stopRequested: boolean = false;
  private reloading?: ReloadContext;
  private policyWrites: number = 0;
  private probeInFlight: boolean = false;
  private connectedHooksArmed: boolean = false;
  private networkResetTimer: number | undefined;
  private networkResetInFlight: boolean = false;
  private networkResetPending: boolean = false;
  private idleCleanupInFlight: boolean = false;
  private desiredDnsServers: string[] | undefined = undefined;
  private appliedDnsKey: string | undefined = undefined;
  private dnsFlushPromise: Promise<void> | undefined = undefined;

  private eventSeq: number = 1;
  private lastBroadcastKey: string = '';
  private stateScheduled: boolean = false;

  private readonly trafficIntervalMs: number;
  private readonly clock: () => number;
  private trafficTimer: number | undefined;
  private trafficActive: boolean = false;
  private trafficGen: number = 0;
  private connectedAtMs: number = 0;
  private baseRx: bigint | undefined;
  private baseTx: bigint | undefined;
  private prevRx: bigint | undefined;
  private prevTx: bigint | undefined;
  private prevSampleMs: number | undefined;

  constructor(private readonly endpoint: ControlEndpoint, private readonly factory: SessionFactory,
    private readonly platformExit: ExtensionExit, private readonly options: HostOptions,
    private readonly log: HostLog = (): void => undefined, private readonly ports: HostPorts = {}) {
    if (!Number.isInteger(options.idleMs) || options.idleMs < 1 || !Number.isInteger(options.flushMs) ||
      options.flushMs < 1) {
      throw new Error('invalid_host_options');
    }
    if (ports.trafficIntervalMs !== undefined &&
      (!Number.isInteger(ports.trafficIntervalMs) || ports.trafficIntervalMs < 1 ||
        ports.trafficIntervalMs > 2147483647)) {
      throw new Error('invalid_host_options');
    }
    this.trafficIntervalMs = ports.trafficIntervalMs ?? DEFAULT_TRAFFIC_INTERVAL_MS;
    this.clock = ports.clock ?? ((): number => Date.now());
  }

  /** Opens the endpoint and arms the idle bound. A failure ends the Extension. */
  open(): void {
    try {
      this.endpoint.open((kind: string, client: number, data: string): void => this.onEvent(kind, client, data));
    } catch (error) {
      this.log('control endpoint failed to open', 'warn');
      this.endQuietly('endpoint_failed');
      return;
    }
    this.log('control endpoint open', 'info');
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.session === undefined) {
        this.log('idle bound reached without start', 'info');
        this.endQuietly('idle');
      }
    }, this.options.idleMs);
  }

  private isEnding(): boolean {
    return this.phase === 'ending' || (this.session !== undefined && this.session.extensionExit() !== 'running');
  }

  snapshot(): ServiceSnapshot {
    // A released session has requested the exit already (ExtensionSession); the reply that carries
    // this snapshot is the last one, so it says 'ending' rather than leaving the client to guess.
    const ending = this.session !== undefined && this.session.extensionExit() !== 'running';
    const phase: ServicePhase = ending ? 'ending' : this.phase;
    const snap: ServiceSnapshot = {
      phase,
      session: this.session === undefined ? idleSession() : this.session.snapshot(),
      reason: this.factory.failureReason()
    };
    if (phase !== 'waiting' && this.session !== undefined) {
      const ref = this.session.profileRef?.() ?? '';
      if (ref.length > 0) {
        snap.profileRef = ref;
      }
      const policy = this.session.policy?.();
      if (policy !== undefined) {
        snap.policy = policy;
      }
    }
    return snap;
  }

  private onEvent(kind: string, client: number, data: string): void {
    if (kind === 'accepted') {
      if (this.isEnding() || this.clients.size >= MAX_CLIENTS_TRACKED) {
        this.endpoint.close(client, 'service_ending');
        return;
      }
      this.clients.set(client, 'pending');
    } else if (kind === 'frame') {
      this.handle(client, data);
    } else if (kind === 'closed') {
      this.clients.delete(client);
      this.subscribers.delete(client);
      this.clientInFlight.delete(client);
      this.syncTrafficTimer();
      this.notifySettled();
    } else {
      this.log('control connection rejected', 'warn');
    }
  }

  private reply(id: number, ok: boolean, error?: string): ControlResponse {
    const response: ControlResponse = { v: CONTROL_PROTOCOL, id: id, ok: ok, epoch: this.options.epoch };
    if (error !== undefined) {
      response.error = error;
    }
    return response;
  }

  private send(client: number, payload: ControlResponse | ControlEvent): void {
    if (!this.endpoint.send(client, JSON.stringify(payload))) {
      this.clients.delete(client);
      this.subscribers.delete(client);
      this.clientInFlight.delete(client);
      this.syncTrafficTimer();
      this.notifySettled();
    }
  }

  private fail(client: number, id: number, reason: string): void {
    // Closing is asynchronous. Ignore frames already queued behind the rejection.
    this.clients.set(client, 'closing');
    this.subscribers.delete(client);
    this.syncTrafficTimer();
    this.send(client, this.reply(id, false, reason));
    this.endpoint.close(client, reason);
  }

  private handle(client: number, line: string): void {
    if (!this.clients.has(client)) {
      // Never keep a connection whose frames are ignored: the client must reconnect and resync.
      this.endpoint.close(client, 'unknown_client');
      return;
    }
    if (this.clients.get(client) === 'closing') return;
    let request: ControlRequest;
    try {
      request = parseRequest(line);
    } catch (error) {
      this.fail(client, 0, 'invalid_request');
      return;
    }
    if (request.m === 'hello') {
      if (request.rev !== this.options.revision) {
        this.fail(client, request.id, 'revision_mismatch');
        return;
      }
      this.checkTunnel();
      this.clients.set(client, 'verified');
      const hello = this.reply(request.id, true);
      hello.rev = this.options.revision;
      hello.snapshot = this.snapshot();
      this.send(client, hello);
      return;
    }
    if (this.clients.get(client) !== 'verified') {
      this.fail(client, request.id, 'hello_required');
      return;
    }
    if (request.epoch !== this.options.epoch) {
      // Not a framing violation: the client resynchronizes with hello.
      this.send(client, this.reply(request.id, false, 'stale_epoch'));
      return;
    }
    // Stop cancels the session synchronously. Other writes acquire their
    // reload/write guards before yielding, so admission and the check are atomic.
    if (request.expectedOp !== undefined) {
      if (request.m !== 'stop' && (this.stopRequested || this.isEnding())) {
        this.send(client, this.reply(request.id, false, 'ending'));
        return;
      }
      if (request.expectedOp !== this.session?.snapshot().operationId) {
        const stale = this.reply(request.id, false, 'stale_operation');
        if (request.m === 'stop') stale.snapshot = this.snapshot();
        this.send(client, stale);
        return;
      }
    }
    if (request.m === 'snapshot') {
      this.checkTunnel();
      const response = this.reply(request.id, true);
      response.snapshot = this.snapshot();
      this.send(client, response);
    } else if (request.m === 'start' && request.start !== undefined) {
      this.send(client, this.start(request.id, request.start.op, request.start.profileRef, request.start.policy));
    } else if (request.m === 'reload' && request.reload !== undefined) {
      const reload = request.reload;
      this.trackAsync(client, request.id, () =>
        this.handleReload(client, request.id, reload.op, reload.profileRef, reload.policy));
    } else if (request.m === 'stop') {
      this.track(this.stop(client, request.id));
    } else if (request.m === 'subscribe' && request.subscribe !== undefined) {
      this.subscribe(client, request.id, request.subscribe);
    } else if (request.m === 'unsubscribe') {
      this.unsubscribe(client, request.id);
    } else if (request.m === 'logs' && request.logs !== undefined) {
      this.pullLogs(client, request.id, request.logs.afterSeq, request.logs.limit, request.logs.clear === true);
    } else if (request.m === 'groups' && request.groups !== undefined) {
      const groups = request.groups;
      this.trackAsync(client, request.id, () => this.handleGroups(client, request.id, groups));
    } else if (request.m === 'select' && request.select !== undefined) {
      const select = request.select;
      this.trackAsync(client, request.id, () => this.handleSelectNode(client, request.id, select));
    } else if (request.m === 'connections' && request.connections !== undefined) {
      const args = request.connections;
      this.trackAsync(client, request.id, () => this.handleConnections(client, request.id, args));
    } else if (request.m === 'probe' && request.probe !== undefined) {
      const probe = request.probe;
      this.trackAsync(client, request.id, () => this.handleProbe(client, request.id, probe));
    } else if (request.m === 'get_mode') {
      this.trackAsync(client, request.id, () => this.handleGetMode(client, request.id));
    } else if (request.m === 'set_mode' && request.mode !== undefined) {
      const mode = request.mode;
      this.trackAsync(client, request.id, () => this.handleSetMode(client, request.id, mode));
    }
  }

  private subscribe(client: number, id: number, args: SubscribeArgs): void {
    if (this.isEnding()) {
      const ending = this.reply(id, false, 'ending');
      ending.snapshot = this.snapshot();
      this.send(client, ending);
      return;
    }
    this.subscribers.set(client, { state: args.state, traffic: args.traffic });
    const response = this.reply(id, true);
    response.subscribed = { state: args.state, traffic: args.traffic };
    response.snapshot = this.snapshot();
    this.send(client, response);
    this.syncTrafficTimer();
  }

  private unsubscribe(client: number, id: number): void {
    this.subscribers.delete(client);
    const response = this.reply(id, true);
    response.snapshot = this.snapshot();
    this.send(client, response);
    this.syncTrafficTimer();
  }

  private pullLogs(client: number, id: number, afterSeq: number, limit: number, clear: boolean): void {
    let page: LogPage;
    try {
      const cursor = Math.max(afterSeq, this.clearedThrough);
      page = this.ports.logs !== undefined ? this.ports.logs.pull(cursor, limit) : emptyLogs();
      if (clear) {
        if (page.nextSeq < cursor) throw new Error('invalid_log_cursor');
        this.clearedThrough = cursor;
      }
      if (!this.reloading && this.session?.snapshot().state === 'Connected') {
        const mode = this.factory.logMode?.();
        if (mode !== undefined) page.mode = mode;
      }
      if (this.clearedThrough > 0) page.clearedThrough = this.clearedThrough;
    } catch (_error) {
      this.send(client, this.reply(id, false, 'logs_unavailable'));
      return;
    }
    const response = this.reply(id, true);
    response.logs = page;
    if (utf8Length(JSON.stringify(response)) > MAX_RESPONSE_BYTES) {
      this.send(client, this.reply(id, false, 'response_too_large'));
      return;
    }
    this.send(client, response);
  }

  private errorCodeFrom(error: unknown, fallback: string): string {
    const code = (error as { code?: string } | undefined)?.code;
    if (typeof code === 'string' && code.length > 0) {
      return diagnosticCode(code);
    }
    const msg = (error as Error | undefined)?.message ?? '';
    return msg.length > 0 ? diagnosticCode(msg) : fallback;
  }

  private checkNodeControlReady(client: number, id: number): RuntimeNodeControl | undefined {
    if (this.isEnding()) {
      const ending = this.reply(id, false, 'ending');
      ending.snapshot = this.snapshot();
      this.send(client, ending);
      return undefined;
    }
    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {
      this.send(client, this.reply(id, false, 'not_running'));
      return undefined;
    }
    if (this.ports.nodes === undefined) {
      this.send(client, this.reply(id, false, 'unsupported'));
      return undefined;
    }
    return this.ports.nodes;
  }

  private async handleConnections(client: number, id: number, args: ConnectionArgs): Promise<void> {
    const nodes = this.checkNodeControlReady(client, id);
    if (!nodes) return;
    if (this.reloading) {
      this.send(client, this.reply(id, false, 'busy'));
      return;
    }
    try {
      const response = this.reply(id, true);
      if (args.action === 'counts') {
        response.connectionCounts = await nodes.connectionCounts();
      } else {
        response.connections = await nodes.connections(args);
      }
      this.send(client, response);
    } catch (error) {
      this.send(client, this.reply(id, false, this.errorCodeFrom(error, 'core_error')));
    }
  }

  private async handleGroups(client: number, id: number, args: GroupsArgs): Promise<void> {
    const nodes = this.checkNodeControlReady(client, id);
    if (nodes === undefined) {
      return;
    }
    try {
      const operation = this.session?.snapshot().operationId;
      const page = await nodes.listGroups(args.offset, args.limit);
      const response = this.reply(id, true);
      response.groups = page;
      if (utf8Length(JSON.stringify(response)) > MAX_RESPONSE_BYTES) {
        this.send(client, this.reply(id, false, 'response_too_large'));
        return;
      }
      const tag = this.ports.globalSelectorTag?.('shared');
      if (tag && operation) {
        const member = page.groups.find(group => group.id === tag && group.selectable)?.selected;
        if (member && validNodeId(member)) this.rememberSharedMember(operation, member);
      }
      this.send(client, response);
    } catch (error) {
      this.send(client, this.reply(id, false, this.errorCodeFrom(error, 'core_error')));
    }
  }

  // A shared selector can restore its own member. Never overwrite a later selection or replacement.
  private rememberSharedMember(operationId: string, member: string): void {
    const current = this.session?.snapshot();
    const policy = this.session?.policy();
    if (this.stopRequested || current?.state !== 'Connected' || current.operationId !== operationId ||
      !policy || policy.globalOutbound) return;
    if (this.reloading) {
      if (this.reloading.operationId === operationId) this.reloading.discoveredMember = member;
      return;
    }
    this.session?.setPolicy({ ...policy, globalOutbound: member });
    this.scheduleStateEvent();
  }

  private async handleSelectNode(client: number, id: number, args: SelectNodeArgs): Promise<void> {
    const nodes = this.checkNodeControlReady(client, id);
    if (nodes === undefined) {
      return;
    }
    if (this.reloading) {
      this.send(client, this.reply(id, false, 'busy'));
      return;
    }
    this.policyWrites++;
    try {
      await nodes.selectNode(args.groupId, args.nodeId);
      if (this.isEnding() || this.stopRequested || this.session?.snapshot().state !== 'Connected') {
        this.send(client, this.reply(id, false, 'ending'));
        return;
      }
      const globalTag = this.ports.globalSelectorTag?.('any') ?? '';
      if (globalTag.length > 0 && args.groupId === globalTag && this.session !== undefined) {
        const prev = this.session.policy?.() ?? { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
        this.session.setPolicy?.({ ...prev, globalOutbound: args.nodeId });
      }
      const response = this.reply(id, true);
      response.snapshot = this.snapshot();
      this.send(client, response);
      this.scheduleStateEvent();
    } catch (error) {
      this.send(client, this.reply(id, false, this.errorCodeFrom(error, 'core_error')));
    } finally {
      this.policyWrites--;
    }
  }

  private async handleProbe(client: number, id: number, args: ProbeArgs): Promise<void> {
    const nodes = this.checkNodeControlReady(client, id);
    if (nodes === undefined) {
      return;
    }
    if (this.probeInFlight) {
      this.send(client, this.reply(id, false, 'probe_busy'));
      return;
    }
    this.probeInFlight = true;
    try {
      const page = await nodes.probe(args);
      const response = this.reply(id, true);
      response.probe = page;
      if (utf8Length(JSON.stringify(response)) > MAX_RESPONSE_BYTES) {
        this.send(client, this.reply(id, false, 'response_too_large'));
        return;
      }
      this.send(client, response);
    } catch (error) {
      this.send(client, this.reply(id, false, this.errorCodeFrom(error, 'core_error')));
    } finally {
      this.probeInFlight = false;
    }
  }

  private checkModeControlReady(client: number, id: number): RuntimeModeControl | undefined {
    if (this.isEnding()) {
      const ending = this.reply(id, false, 'ending');
      ending.snapshot = this.snapshot();
      this.send(client, ending);
      return undefined;
    }
    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {
      this.send(client, this.reply(id, false, 'not_running'));
      return undefined;
    }
    if (this.ports.mode === undefined) {
      this.send(client, this.reply(id, false, 'mode_unavailable'));
      return undefined;
    }
    return this.ports.mode;
  }

  private async handleGetMode(client: number, id: number): Promise<void> {
    const modeCtrl = this.checkModeControlReady(client, id);
    if (modeCtrl === undefined) {
      return;
    }
    try {
      const state = await modeCtrl.getMode();
      const response = this.reply(id, true);
      response.modeState = state;
      this.send(client, response);
    } catch (error) {
      this.send(client, this.reply(id, false, this.errorCodeFrom(error, 'mode_unavailable')));
    }
  }

  private async handleSetMode(client: number, id: number, args: SetModeArgs): Promise<void> {
    const modeCtrl = this.checkModeControlReady(client, id);
    if (modeCtrl === undefined) {
      return;
    }
    if (this.reloading) {
      this.send(client, this.reply(id, false, 'busy'));
      return;
    }
    this.policyWrites++;
    try {
      await modeCtrl.setMode(args.mode);
      if (this.isEnding() || this.stopRequested || this.session?.snapshot().state !== 'Connected') {
        this.send(client, this.reply(id, false, 'ending'));
        return;
      }
      if (this.session !== undefined &&
        (args.mode === 'rule' || args.mode === 'global' || args.mode === 'direct')) {
        const prev = this.session.policy?.() ?? { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
        this.session.setPolicy?.({ ...prev, routingMode: args.mode });
      }
      this.send(client, this.reply(id, true));
      this.scheduleStateEvent();
    } catch (error) {
      this.send(client, this.reply(id, false, this.errorCodeFrom(error, 'mode_not_found')));
    } finally {
      this.policyWrites--;
    }
  }

  private scheduleNetworkReset(): void {
    if (this.isEnding() || this.session === undefined || this.session.snapshot().state !== 'Connected' ||
      this.ports.resetNetwork === undefined) {
      return;
    }
    if (this.networkResetTimer !== undefined) {
      clearTimeout(this.networkResetTimer);
      this.networkResetTimer = undefined;
    }
    const delayMs = this.ports.networkResetDebounceMs ?? 250;
    this.networkResetTimer = setTimeout((): void => {
      this.networkResetTimer = undefined;
      void this.runNetworkReset();
    }, delayMs) as unknown as number;
  }

  private async runNetworkReset(): Promise<void> {
    if (this.isEnding() || this.session === undefined || this.session.snapshot().state !== 'Connected' ||
      this.ports.resetNetwork === undefined) {
      return;
    }
    if (this.networkResetInFlight || this.reloading) {
      this.networkResetPending = true;
      return;
    }
    this.networkResetInFlight = true;
    try {
      await this.ports.resetNetwork();
      this.log('network reset ok', 'info');
    } catch (_error) {
      this.log('network reset failed', 'warn');
    } finally {
      this.networkResetInFlight = false;
      this.notifySettled();
      this.resumeNetworkReset();
    }
  }

  private resumeNetworkReset(): void {
    if (!this.networkResetPending || this.reloading || this.networkResetInFlight) return;
    this.networkResetPending = false;
    this.scheduleNetworkReset();
  }

  // One-shot maintenance. Never replay a screen event on a replacement core.
  private async closeIdleConnections(): Promise<void> {
    if (this.idleCleanupInFlight || this.reloading || this.stopRequested || this.isEnding() ||
      this.session?.snapshot().state !== 'Connected' || this.ports.closeIdleConnections === undefined) {
      return;
    }
    this.idleCleanupInFlight = true;
    try {
      await this.ports.closeIdleConnections();
      this.log('idle connection cleanup ok', 'info');
    } catch (_error) {
      this.log('idle connection cleanup failed', 'warn');
    } finally {
      this.idleCleanupInFlight = false;
    }
  }

  private requestLocalDns(servers: string[]): Promise<void> {
    if (this.ports.setLocalDns === undefined || this.isEnding()) {
      return Promise.resolve();
    }
    this.desiredDnsServers = servers.slice();
    if (this.dnsFlushPromise !== undefined) return this.dnsFlushPromise;
    // Publish ownership before the first synchronous write, including during start.
    let finish: () => void = (): void => {};
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    this.dnsFlushPromise = pending;
    void this.flushLocalDns().finally(finish);
    return pending;
  }

  private async flushLocalDns(): Promise<void> {
    try {
      while (!this.isEnding() && this.ports.setLocalDns !== undefined && this.desiredDnsServers !== undefined) {
        const target = this.desiredDnsServers.slice();
        const key = target.join(',');
        if (key === this.appliedDnsKey) {
          break;
        }
        try {
          await this.ports.setLocalDns(target);
          this.appliedDnsKey = key;
          this.log('local dns updated', 'info', target.length);
        } catch (_error) {
          this.log('local dns update failed', 'warn');
          this.appliedDnsKey = undefined;
          if (this.desiredDnsServers?.join(',') === key) break;
        }
      }
    } finally {
      this.dnsFlushPromise = undefined;
    }
  }

  private stopNetworkMonitor(): void {
    if (this.networkResetTimer !== undefined) {
      clearTimeout(this.networkResetTimer);
      this.networkResetTimer = undefined;
    }
    this.networkResetPending = false;
    this.desiredDnsServers = undefined;
    this.appliedDnsKey = undefined;
    this.ports.network?.stop();
    this.ports.screen?.stop();
  }

  private start(id: number, op: string, profileRef: string, policy?: SessionPolicy): ControlResponse {
    if (this.isEnding()) {
      const ending = this.reply(id, false, 'ending');
      ending.snapshot = this.snapshot();
      return ending;
    }
    let response: ControlResponse;
    try {
      if (this.session === undefined) {
        if (this.idleTimer !== undefined) {
          clearTimeout(this.idleTimer);
          this.idleTimer = undefined;
        }
        this.phase = 'session';
        this.session = this.factory.create({ end: (): Promise<void> => this.end('released') });
        if (typeof this.session.setObserver === 'function') {
          this.session.setObserver(() => this.onSessionStateChange());
        }
      }
      if (this.ports.setLocalDns !== undefined && this.ports.network?.snapshotDns !== undefined) {
        const initialDns = this.ports.network.snapshotDns();
        void this.requestLocalDns(initialDns);
      }
      this.session.start(op, profileRef, policy);
      response = this.reply(id, true);
    } catch (error) {
      // One session per process: another op is refused, including after a clean stop.
      const message = (error as Error).message;
      response = this.reply(id, false, message === 'process_session_used' || message === 'busy' ? 'busy' :
        diagnosticCode(message));
      // The idle bound is gone and no release will end the Extension if the session could not be created
      // or never accepted an operation: end it here instead of waiting for the system.
      if (this.session === undefined || this.session.snapshot().operationId === '') {
        this.endQuietly('start_refused');
      }
    }
    response.snapshot = this.snapshot();
    this.scheduleStateEvent();
    return response;
  }

  private async handleReload(client: number, id: number, op: string, profileRef: string,
    policy?: SessionPolicy): Promise<void> {
    if (this.stopRequested || this.isEnding()) {
      const ending = this.reply(id, false, 'ending');
      ending.snapshot = this.snapshot();
      this.send(client, ending);
      return;
    }
    if (this.session === undefined || this.session.snapshot().state !== 'Connected') {
      const notRunning = this.reply(id, false, 'not_running');
      notRunning.snapshot = this.snapshot();
      this.send(client, notRunning);
      return;
    }
    if (this.reloading) {
      const busy = this.reply(id, false, 'busy');
      busy.snapshot = this.snapshot();
      this.send(client, busy);
      return;
    }
    const changeContext: ReloadContext = { operationId: this.session.snapshot().operationId };
    this.reloading = changeContext;
    try {
      // Native rejects resets during reload. Drain earlier writes and resets under one deadline.
      const draining = (): boolean => this.policyWrites > 0 || this.networkResetInFlight;
      if (draining()) {
        await this.waitUntil(() => !draining() || this.stopRequested || this.isEnding(), Date.now() + 1000);
        if (draining() || this.stopRequested || this.isEnding()) {
          const blocked = this.reply(id, false, this.stopRequested || this.isEnding() ? 'ending' : 'busy');
          blocked.snapshot = this.snapshot();
          this.send(client, blocked);
          return;
        }
      }
      if (this.ports.setLocalDns !== undefined && this.ports.network?.snapshotDns !== undefined) {
        const currentDns = this.ports.network.snapshotDns();
        await this.requestLocalDns(currentDns);
      }
      if (this.stopRequested || this.isEnding() || this.session.snapshot().state !== 'Connected') {
        throw new Error('ending');
      }
      const change = await this.session.applyChange(op, profileRef, policy);
      if (this.stopRequested || this.isEnding() || this.session.snapshot().state !== 'Connected') {
        throw new Error('ending');
      }
      const response = this.reply(id, true);
      response.change = change;
      response.snapshot = this.snapshot();
      this.send(client, response);
    } catch (error) {
      const response = this.reply(id, false, this.errorCodeFrom(error, 'reload_failed'));
      response.snapshot = this.snapshot();
      this.send(client, response);
    } finally {
      this.reloading = undefined;
      this.resumeNetworkReset();
      // Publish discovery separately from the reply. Never carry it into a replacement core.
      if (changeContext.discoveredMember) {
        this.rememberSharedMember(changeContext.operationId, changeContext.discoveredMember);
      }
    }
    this.scheduleStateEvent();
  }

  private async stop(client: number, id: number): Promise<void> {
    if (this.stopRequested) {
      const repeated = this.reply(id, false, 'already_stopping');
      repeated.snapshot = this.snapshot();
      this.send(client, repeated);
      return;
    }
    this.stopRequested = true;
    this.notifySettled();
    if (this.session === undefined) {
      // Stop before start: nothing to release; the waiting Extension ends.
      const response = this.reply(id, true);
      this.phase = 'ending';
      response.snapshot = this.snapshot();
      this.send(client, response);
      this.endQuietly('stopped_waiting');
      return;
    }
    const session = this.session;
    await session.stop();
    // After a timed-out stop the release keeps running; the reply says Stopping/stop_timeout and a
    // later stop may be sent again to observe the outcome.
    if (session.snapshot().state === 'Stopping') {
      this.stopRequested = false;
    }
    const response = this.reply(id, true);
    response.snapshot = this.snapshot();
    this.send(client, response);
    this.scheduleStateEvent();
  }

  private cancelTunnelConfirmation(): void {
    if (this.tunnelConfirmation !== undefined) {
      clearTimeout(this.tunnelConfirmation);
      this.tunnelConfirmation = undefined;
    }
  }

  // Repeated requests must neither shorten nor postpone the confirmation window.
  private checkTunnel(confirm: boolean = false): void {
    const session = this.session;
    if (this.ports.tunnelState === undefined || this.isEnding() || this.stopRequested ||
      session === undefined || session.snapshot().state !== 'Connected') {
      return;
    }
    let state = 'unknown';
    try {
      state = this.ports.tunnelState();
    } catch (_error) {
      // A failed probe is not evidence of a lost tunnel.
    }
    const event: ProcessEventKind = state === 'up' ? 'tunnel_up' : state === 'down' ? 'tunnel_down' :
      state === 'missing' ? 'tunnel_missing' : 'tunnel_unknown';
    if (event !== this.lastTunnelEvent) {
      this.lastTunnelEvent = event;
      this.ports.record?.(event);
    }
    if (state !== 'down' && state !== 'missing') {
      this.cancelTunnelConfirmation();
    } else if (confirm) {
      // The coordinator owns release, timeout handling and eventual Extension exit.
      this.ports.record?.('tunnel_lost');
      void session.stop();
    } else if (this.tunnelConfirmation === undefined) {
      this.tunnelConfirmation = setTimeout((): void => {
        this.tunnelConfirmation = undefined;
        if (this.session === session) {
          this.checkTunnel(true);
        }
      }, 1000);
    }
  }

  private onSessionStateChange(): void {
    const snap = this.snapshot();
    if (snap.session.state === 'Connected') {
      if (this.connectedAtMs === 0) {
        this.connectedAtMs = this.clock();
      }
      if (!this.connectedHooksArmed) {
        this.connectedHooksArmed = true;
        this.checkTunnel();
        if (this.ports.network !== undefined) {
          this.ports.network.start(
            (): void => {
              this.scheduleNetworkReset();
            },
            (servers: string[]): void => {
              void this.requestLocalDns(servers);
            }
          );
        }
        if (this.ports.screen !== undefined) {
          this.ports.screen.start((): void => {
            void this.closeIdleConnections();
          });
        }
      }
    } else {
      this.cancelTunnelConfirmation();
      const session = snap.session;
      const event: ProcessEventKind | undefined = session.state === 'Stopping' ?
        (session.error === 'stop_timeout' ? 'release_timeout' : 'release_started') :
        session.state === 'Idle' ? 'release_done' : session.error === 'cleanup_failed' ? 'cleanup_failed' : undefined;
      if (event && event !== this.lastCleanupEvent) {
        this.lastCleanupEvent = event;
        this.ports.record?.(event);
      }
      // Starting is delivered synchronously after snapshotDns(), before the
      // listener is armed. Preserve that baseline for registration replay.
      if (session.state !== 'Starting') this.stopNetworkMonitor();
    }
    this.syncTrafficTimer();
    this.scheduleStateEvent();
  }

  private scheduleStateEvent(): void {
    if (this.stateScheduled) {
      return;
    }
    this.stateScheduled = true;
    Promise.resolve().then(() => {
      this.stateScheduled = false;
      this.flushStateEvent();
    }).catch((): void => {
      this.log('state event flush failed', 'warn');
    });
  }

  private flushStateEvent(): void {
    const snap = this.snapshot();
    const key = JSON.stringify(snap);
    if (key === this.lastBroadcastKey) {
      return;
    }
    this.lastBroadcastKey = key;
    const targets: number[] = [];
    this.subscribers.forEach((sub: SubscribeArgs, client: number) => {
      if (sub.state) {
        targets.push(client);
      }
    });
    if (targets.length === 0) {
      return;
    }
    const event: ControlEvent = {
      v: CONTROL_PROTOCOL,
      ev: 'state',
      epoch: this.options.epoch,
      seq: this.eventSeq++,
      snapshot: snap
    };
    targets.forEach((client: number) => this.send(client, event));
  }

  private shouldSampleTraffic(): boolean {
    if (this.isEnding() || this.phase !== 'session' || this.session === undefined ||
      this.session.snapshot().state !== 'Connected') {
      return false;
    }
    let wanted = false;
    this.subscribers.forEach((sub: SubscribeArgs) => {
      if (sub.traffic) {
        wanted = true;
      }
    });
    return wanted;
  }

  private syncTrafficTimer(): void {
    const want = this.shouldSampleTraffic();
    if (!want) {
      this.clearTrafficTimer();
      return;
    }
    if (this.trafficActive) {
      return;
    }
    this.trafficActive = true;
    if (this.connectedAtMs === 0) {
      this.connectedAtMs = this.clock();
    }
    this.scheduleNextTrafficTick();
  }

  private clearTrafficTimer(): void {
    this.trafficActive = false;
    this.trafficGen++;
    if (this.trafficTimer !== undefined) {
      clearTimeout(this.trafficTimer);
      this.trafficTimer = undefined;
    }
  }

  private scheduleNextTrafficTick(): void {
    if (!this.trafficActive || this.trafficTimer !== undefined) {
      return;
    }
    this.trafficTimer = setTimeout(() => {
      this.trafficTimer = undefined;
      this.runTrafficTick().catch(() => {});
    }, this.trafficIntervalMs);
  }

  private async runTrafficTick(): Promise<void> {
    if (!this.trafficActive || !this.shouldSampleTraffic()) {
      this.clearTrafficTimer();
      return;
    }
    this.checkTunnel();
    const gen = this.trafficGen;
    let counters: TrafficCounters | undefined = undefined;
    if (this.ports.traffic !== undefined) {
      try {
        counters = await this.ports.traffic.sample();
      } catch (_error) {
        counters = undefined;
      }
    }
    if (gen !== this.trafficGen || !this.trafficActive || !this.shouldSampleTraffic()) {
      return;
    }
    const nowMs = this.clock();
    const uptimeMs = Math.max(0, nowMs - this.connectedAtMs);
    let snapshot: TrafficSnapshot;
    if (counters === undefined) {
      snapshot = { rxBytes: '0', txBytes: '0', rxRateBps: '0', txRateBps: '0', uptimeMs: uptimeMs, available: false };
    } else {
      const rawRx = parseCounter(counters.rxBytes);
      const rawTx = parseCounter(counters.txBytes);
      if (this.baseRx === undefined || this.baseTx === undefined) {
        this.baseRx = rawRx;
        this.baseTx = rawTx;
      }
      const rx = rawRx >= this.baseRx ? rawRx - this.baseRx : 0n;
      const tx = rawTx >= this.baseTx ? rawTx - this.baseTx : 0n;
      let rxRate = 0n;
      let txRate = 0n;
      if (this.prevRx !== undefined && this.prevTx !== undefined && this.prevSampleMs !== undefined &&
        nowMs > this.prevSampleMs) {
        const dtMs = BigInt(nowMs - this.prevSampleMs);
        rxRate = rx >= this.prevRx ? ((rx - this.prevRx) * 1000n) / dtMs : 0n;
        txRate = tx >= this.prevTx ? ((tx - this.prevTx) * 1000n) / dtMs : 0n;
      }
      this.prevRx = rx;
      this.prevTx = tx;
      this.prevSampleMs = nowMs;
      snapshot = {
        rxBytes: rx.toString(),
        txBytes: tx.toString(),
        rxRateBps: rxRate.toString(),
        txRateBps: txRate.toString(),
        uptimeMs: uptimeMs,
        available: true
      };
    }
    const targets: number[] = [];
    this.subscribers.forEach((sub: SubscribeArgs, client: number) => {
      if (sub.traffic) {
        targets.push(client);
      }
    });
    if (targets.length > 0) {
      const event: ControlEvent = {
        v: CONTROL_PROTOCOL,
        ev: 'traffic',
        epoch: this.options.epoch,
        seq: this.eventSeq++,
        traffic: snapshot
      };
      targets.forEach((client: number) => this.send(client, event));
    }
    this.scheduleNextTrafficTick();
  }

  private trackAsync(client: number, id: number, work: () => Promise<void>): void {
    const perClient = this.clientInFlight.get(client) ?? 0;
    if (perClient >= MAX_CLIENT_ASYNC_IN_FLIGHT || this.asyncInFlight >= MAX_ASYNC_IN_FLIGHT) {
      this.send(client, this.reply(id, false, 'busy'));
      return;
    }
    this.clientInFlight.set(client, perClient + 1);
    this.asyncInFlight++;
    this.track(work().finally(() => {
      this.asyncInFlight--;
      const current = this.clientInFlight.get(client);
      if (current !== undefined) {
        if (current <= 1) {
          this.clientInFlight.delete(client);
        } else {
          this.clientInFlight.set(client, current - 1);
        }
      }
    }));
  }

  private track(work: Promise<void>): void {
    this.inFlight++;
    work.catch((): void => this.log('control handler failed', 'warn')).finally(() => {
      this.inFlight--;
      this.notifySettled();
    });
  }

  private notifySettled(): void {
    const waiters = this.settledWaiters;
    this.settledWaiters = [];
    waiters.forEach((wake: () => void) => wake());
  }

  /** Waits until `done` holds, re-checking on every reply or close, at most until `deadline`. */
  private async waitUntil(done: () => boolean, deadline: number): Promise<void> {
    while (!done() && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(1, deadline - Date.now()));
        this.settledWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Ends triggered by the host itself; a failed platform stop leaves the process to the system. */
  private endQuietly(cause: HostExit): void {
    this.end(cause).catch((): void => this.log('platform stop of the extension failed', 'warn'));
  }

  /** Also the session's ExtensionExit: ExtensionSession observes the rejection. */
  private end(cause: HostExit): Promise<void> {
    if (this.ending !== undefined) {
      return this.ending;
    }
    this.phase = 'ending';
    this.cancelTunnelConfirmation();
    this.clearTrafficTimer();
    this.stopNetworkMonitor();
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    this.log(cause, 'info');
    this.ending = this.finish();
    return this.ending;
  }

  private async finish(): Promise<void> {
    // Let the release that triggered this publish its reply first (the session ends us from a timer).
    await Promise.resolve();
    const deadline = Date.now() + this.options.flushMs;
    await this.waitUntil(() => this.inFlight === 0, deadline);
    this.flushStateEvent();
    Array.from(this.clients.keys()).forEach((client: number) => this.endpoint.close(client, 'service_ending'));
    await this.waitUntil(() => this.clients.size === 0, deadline);
    this.clearTrafficTimer();
    try {
      await this.endpoint.stop();
    } catch (error) {
      this.log('control endpoint stop failed', 'warn');
    }
    this.ports.record?.('exit_requested');
    await this.platformExit.end();
  }
}
