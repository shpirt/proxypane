import { common, Want } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo, picker } from '@kit.CoreFileKit';
import { http, vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libproxypane.so';
import {
  ConnectionStatus, CONTROL_SOCKET, ControlSessionClient, LogEntry, ServiceSnapshot, TrafficSnapshot
} from '@proxypane/contract';
import {
  CORE_DIALECT, CORE_FAMILY, CORE_ID, checkProfile, MAX_CONFIG_BYTES
} from '@proxypane/vpn';
import {
  formatProfileRef, ProfileActionError, ProfileManager, ProfileMeta, ProfileStore,
  ProfileValidation, SubscriptionDownloader
} from '@proxypane/profile-store';
import { openProfileStore } from '@proxypane/profile-store/harmony/HarmonyStore';
import { HarmonySubscriptionTransport } from '@proxypane/profile-store/harmony/HarmonySubscriptionTransport';
import { LocalSocketTransport } from '../control/LocalSocketTransport';
import { SelfInfo, selfInfo, VPN_ABILITY } from '../control/ControlRevision';

interface CoreInfo {
  version: number;
  coreId: string;
  familyId: string;
  abi: string;
  linked: boolean;
}

const STATUS_TAG = 'PPStatus';
const CONNECT_DEADLINE_MS = 10000;
const LOG_PULL_LIMIT = 20;
const MAX_DISPLAY_LOGS = 30;

// Validates the bridge's bounded JSON; anything unexpected is shown as unknown, never as a core.
function readCoreInfo(): string {
  try {
    const value = JSON.parse(bridge.coreInfo()) as CoreInfo;
    if (value.version !== 1 || typeof value.coreId !== 'string' || typeof value.linked !== 'boolean') {
      return 'Core: unknown (unexpected bridge response)';
    }
    return `Core: ${value.coreId} (${value.familyId}, ABI ${value.abi}, linked ${value.linked})`;
  } catch (error) {
    return 'Core: unavailable (' + ((error as Error)?.message ?? 'bridge error') + ')';
  }
}

function describe(snapshot: ServiceSnapshot | undefined): string {
  if (snapshot === undefined) {
    return 'no snapshot';
  }
  const reason = snapshot.reason.length > 0 ? ` reason=${snapshot.reason}` : '';
  return `${snapshot.phase} ${snapshot.session.state} error=${snapshot.session.error}${reason}`;
}

function readFile(uri: string): string {
  const file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const size = fileIo.statSync(file.fd).size;
    if (size > MAX_CONFIG_BYTES) {
      throw new Error('profile file is larger than 1 MiB');
    }
    const buffer = new ArrayBuffer(size);
    let offset = 0;
    while (offset < size) {
      const read = fileIo.readSync(file.fd, buffer, { offset: offset, length: size - offset });
      if (read <= 0) {
        break;
      }
      offset += read;
    }
    return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(new Uint8Array(buffer, 0, offset));
  } finally {
    fileIo.closeSync(file);
  }
}

function profileName(uri: string): string {
  const name = decodeURIComponent(uri.substring(uri.lastIndexOf('/') + 1)).replace(/\.json$/i, '');
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (clean.length > 0 ? clean : 'Imported profile').slice(0, 64);
}

/** Minimal M2 page: import one profile from a file into the store (the UI is the only writer),
 * attach/start/stop over the control channel v2, subscribe to state & traffic events, pull
 * sanitized logs, and show the Extension's authoritative snapshot. Status lines are mirrored to
 * hilog (tag PPStatus) without secrets.
 */
@Entry
@Component
struct Index {
  @State coreText: string = readCoreInfo();
  @State profileText: string = 'Profile: loading';
  @State serviceText: string = 'Service: not connected';
  @State trafficText: string = 'Traffic: idle';
  @State messageText: string = '';
  @State logsText: string = 'Logs: none';
  @State probeUrl: string = 'https://1.1.1.1/cdn-cgi/trace';
  @State probeText: string = '';
  @State subName: string = '';
  @State subUrl: string = '';
  @State profiles: ProfileMeta[] = [];
  @State selectedProfileId: string = '';
  @State busy: boolean = false;
  private context: common.UIAbilityContext | undefined = undefined;
  private store: ProfileStore | undefined = undefined;
  private manager: ProfileManager | undefined = undefined;
  private profile: ProfileMeta | undefined = undefined;
  private self: SelfInfo | undefined = undefined;
  private client: ControlSessionClient = new ControlSessionClient(
    (): LocalSocketTransport => new LocalSocketTransport(),
    {
      onStatus: (status: ConnectionStatus, detail?: string): void => this.onStatusChanged(status, detail),
      onSnapshot: (snapshot: ServiceSnapshot): void => this.onSnapshotUpdated(snapshot),
      onTraffic: (traffic: TrafficSnapshot): void => this.onTrafficUpdated(traffic),
      onServiceEnded: (abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined): void =>
        this.onServiceEnded(abnormal, lastSnapshot)
    }
  );
  private lastSnapshot: ServiceSnapshot | undefined = undefined;
  private logCursor: number = 0;
  private logLines: string[] = [];

  aboutToAppear(): void {
    try {
      this.context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      this.self = selfInfo();
      this.store = openProfileStore(this.context);
      this.manager = new ProfileManager({
        store: this.store,
        coreIds: [CORE_ID],
        family: CORE_FAMILY,
        dialect: CORE_DIALECT,
        maxConfigBytes: MAX_CONFIG_BYTES,
        check: (body: string): ProfileValidation => checkProfile(body),
        downloader: new SubscriptionDownloader(new HarmonySubscriptionTransport()),
        isVpnActive: (): boolean => this.isVpnSessionActive()
      });
    } catch (error) {
      this.show('message', `Setup failed: ${(error as Error)?.message ?? 'unknown'}`);
      return;
    }
    this.refreshProfile();
    this.run(() => this.attachExisting());
  }

  aboutToDisappear(): void {
    this.client.close().catch(() => {});
  }

  /** logText replaces text in hilog when the UI line holds data the log must not (addresses). */
  private show(kind: string, text: string, logText?: string): void {
    if (kind === 'profile') {
      this.profileText = text;
    } else if (kind === 'service') {
      this.serviceText = text;
    } else if (kind === 'traffic') {
      this.trafficText = text;
    } else if (kind === 'logs') {
      this.logsText = text;
    } else if (kind === 'probe') {
      this.probeText = text;
    } else {
      this.messageText = text;
    }
    hilog.info(0x0000, STATUS_TAG, '%{public}s: %{public}s', kind, logText ?? text);
  }

  private onStatusChanged(status: ConnectionStatus, detail?: string): void {
    if (status === 'syncing') {
      this.show('service', `Service: syncing (${detail ?? 'reconnecting'}); last ${describe(this.lastSnapshot)}`);
    }
  }

  private onSnapshotUpdated(snapshot: ServiceSnapshot): void {
    const prev = describe(this.lastSnapshot);
    this.lastSnapshot = snapshot;
    const next = describe(snapshot);
    if (next !== prev) {
      this.show('service', `Service: ${next}`);
    }
  }

  private onTrafficUpdated(traffic: TrafficSnapshot): void {
    if (!traffic.available) {
      this.trafficText = `Traffic: unavailable (uptime ${Math.floor(traffic.uptimeMs / 1000)}s)`;
      return;
    }
    this.trafficText = `Traffic: rx=${traffic.rxBytes}B (${traffic.rxRateBps} B/s) ` +
      `tx=${traffic.txBytes}B (${traffic.txRateBps} B/s) uptime=${Math.floor(traffic.uptimeMs / 1000)}s`;
  }

  private onServiceEnded(abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined): void {
    this.lastSnapshot = undefined;
    this.trafficText = 'Traffic: idle';
    this.logCursor = 0;
    this.logLines = [];
    this.logsText = 'Logs: none';
    if (abnormal) {
      this.show('service', `Service: ended unexpectedly (last ${describe(lastSnapshot)})`);
    } else {
      this.show('service', `Service: ended (last ${describe(lastSnapshot)})`);
    }
  }

  private async attachExisting(): Promise<void> {
    const self = this.self;
    if (self === undefined) {
      return;
    }
    const existing = await this.client.attach(this.endpoint(), self.revision);
    if (existing !== undefined && existing.phase !== 'ending') {
      await this.client.subscribe({ state: true, traffic: true });
    }
  }

  private isVpnSessionActive(): boolean {
    const status = this.client.connectionStatus;
    if (status === 'service_ended') {
      return false;
    }
    if (this.client.connected || status === 'connecting' || status === 'syncing') {
      return true;
    }
    const snap = this.lastSnapshot;
    return snap !== undefined && snap.phase !== 'ending' && snap.session.state !== 'Idle';
  }

  private async refreshProfile(): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      const selected = await manager.selectedId();
      const list = await manager.list();
      this.selectedProfileId = selected;
      this.profiles = list;
      this.profile = list.find((meta: ProfileMeta) => meta.id === selected);
      const meta = this.profile;
      this.show('profile', meta === undefined || meta.current === null ? 'Profile: none imported' :
        `Profile: ${meta.name} (r${meta.current.rev}, ${meta.current.bytes} bytes, ${meta.status})`);
    } catch (error) {
      this.show('profile', `Profile: unreadable (${(error as Error)?.message ?? 'unknown'})`);
    }
  }

  private formatActionError(prefix: string, error: Object): string {
    if (error instanceof ProfileActionError) {
      return `${prefix}: ${(error as ProfileActionError).message}`;
    }
    return `${prefix}: ${(error as Error)?.message ?? 'store error'}`;
  }

  private async importProfile(): Promise<void> {
    const manager = this.manager;
    const context = this.context;
    if (manager === undefined || context === undefined) {
      return;
    }
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 1;
    options.fileSuffixFilters = ['.json'];
    const uris = await new picker.DocumentViewPicker(context).select(options);
    if (uris.length === 0) {
      this.show('message', 'Import cancelled');
      return;
    }
    try {
      const outcome = await manager.importFile(profileName(uris[0]), readFile(uris[0]), true);
      const notes = outcome.notes.length > 0 ? `; notes: ${outcome.notes.join(', ')}` : '';
      this.show('message', `Imported${notes}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Import refused', error as Object));
    }
  }

  private async addSubscription(): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    const name = this.subName;
    const url = this.subUrl;
    // Clear the URL input immediately so credentials/tokens do not linger in UI state.
    this.subUrl = '';
    try {
      const outcome = await manager.addSubscription(name, url, true);
      this.subName = '';
      const notes = outcome.notes.length > 0 ? `; notes: ${outcome.notes.join(', ')}` : '';
      this.show('message', `Subscription added (${outcome.meta.host})${notes}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Subscription failed', error as Object));
    }
  }

  private async selectProfile(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      const meta = await manager.select(id);
      this.show('message', `Selected ${meta.name}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Select failed', error as Object));
    }
  }

  private async refreshSubscription(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      const outcome = await manager.refreshSubscription(id);
      const notes = outcome.notes.length > 0 ? `; notes: ${outcome.notes.join(', ')}` : '';
      this.show('message', `Updated ${outcome.meta.name} (r${outcome.meta.current?.rev ?? 0})${notes}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Refresh failed', error as Object));
    }
  }

  private async updateSubscriptionUrl(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    const url = this.subUrl;
    this.subUrl = '';
    try {
      const meta = await manager.updateSubscriptionUrl(id, url);
      this.show('message', `Updated URL (${meta.host})`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('URL update failed', error as Object));
    }
  }

  private async rollbackProfile(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      const outcome = await manager.rollback(id);
      this.show('message', `Rolled back ${outcome.meta.name} to r${outcome.meta.current?.rev ?? 0}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Rollback failed', error as Object));
    }
  }

  private async deleteProfile(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      await manager.deleteProfile(id);
      this.show('message', 'Profile deleted');
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Delete failed', error as Object));
    }
  }

  private endpoint(): string {
    return `${this.context?.filesDir ?? ''}/${CONTROL_SOCKET}`;
  }

  private async connectVpn(): Promise<void> {
    const meta = this.profile;
    const self = this.self;
    if (meta === undefined || meta.current === null || self === undefined) {
      this.show('message', 'Import a profile first');
      return;
    }
    if (!this.client.connected) {
      let existing: ServiceSnapshot | undefined;
      try {
        existing = await this.client.attach(this.endpoint(), self.revision);
      } catch (_error) {
        this.show('service', 'Service: previous session status unknown; use Disconnect to stop');
        return;
      }
      if (existing !== undefined) {
        if (existing.phase === 'session') {
          await this.client.subscribe({ state: true, traffic: true });
          this.show('message', 'Attached to running session');
          return;
        }
        if (existing.phase === 'ending') {
          this.show('message', 'Previous session is still ending; wait and retry');
          return;
        }
        // existing.phase === 'waiting': subscribe before start so fast failures deliver ending state.
        this.logCursor = 0;
        this.logLines = [];
        this.logsText = 'Logs: none';
        await this.client.subscribe({ state: true, traffic: true });
        const op = util.generateRandomUUID(true).toLowerCase();
        await this.client.start(op, formatProfileRef(meta.id, meta.current.rev));
        return;
      }
    } else if (this.lastSnapshot !== undefined) {
      if (this.lastSnapshot.phase === 'session') {
        this.show('message', 'Session already active');
        return;
      }
      if (this.lastSnapshot.phase === 'ending') {
        this.show('message', 'Previous session is still ending; wait and retry');
        return;
      }
      this.logCursor = 0;
      this.logLines = [];
      this.logsText = 'Logs: none';
      await this.client.subscribe({ state: true, traffic: true });
      const op = util.generateRandomUUID(true).toLowerCase();
      await this.client.start(op, formatProfileRef(meta.id, meta.current.rev));
      return;
    }
    this.logCursor = 0;
    this.logLines = [];
    this.logsText = 'Logs: none';
    const want: Want = { bundleName: self.bundleName, abilityName: VPN_ABILITY };
    this.show('service', 'Service: starting (authorization may be requested)');
    // The first start shows the system authorization dialog; the Extension then waits for start.
    await vpnExtension.startVpnExtensionAbility(want);
    await this.client.connectWithRetry(this.endpoint(), self.revision, CONNECT_DEADLINE_MS);
    await this.client.subscribe({ state: true, traffic: true });
    const op = util.generateRandomUUID(true).toLowerCase();
    await this.client.start(op, formatProfileRef(meta.id, meta.current.rev));
  }

  private async disconnectVpn(): Promise<void> {
    const self = this.self;
    if (self === undefined) {
      return;
    }
    this.show('service', 'Service: stopping');
    try {
      const result = await this.client.stop(this.endpoint(), self.revision);
      if (result.ended) {
        this.lastSnapshot = undefined;
        this.show('service', `Service: ended (last ${describe(result.snapshot)})`);
      } else {
        this.show('service', `Service: ${describe(result.snapshot)}`);
      }
    } catch (error) {
      this.show('service', `Service: stop state unknown (${(error as Error)?.message ?? 'error'})`);
    }
  }

  private async pullLogs(): Promise<void> {
    if (!this.client.connected) {
      this.show('message', 'Not connected to service');
      return;
    }
    const page = await this.client.pullLogs(this.logCursor, LOG_PULL_LIMIT);
    this.logCursor = page.nextSeq;
    if (page.dropped > 0) {
      this.logLines.push(`[dropped ${page.dropped} earlier entries]`);
    }
    page.entries.forEach((entry: LogEntry) => {
      this.logLines.push(`#${entry.seq} [${entry.level}] ${entry.text}`);
    });
    if (this.logLines.length > MAX_DISPLAY_LOGS) {
      this.logLines = this.logLines.slice(this.logLines.length - MAX_DISPLAY_LOGS);
    }
    this.logsText = this.logLines.length === 0 ? 'Logs: none' : this.logLines.join('\n');
  }

  private async probe(): Promise<void> {
    const url = this.probeUrl.trim();
    if (!/^https?:\/\/[^\s]{1,200}$/.test(url)) {
      this.show('probe', 'Probe: enter an http(s) URL');
      return;
    }
    const request = http.createHttp();
    const started = Date.now();
    try {
      const response = await request.request(url, {
        method: http.RequestMethod.GET, connectTimeout: 8000, readTimeout: 8000,
        expectDataType: http.HttpDataType.STRING
      });
      const body = typeof response.result === 'string' ? response.result : '';
      const ip = body.split('\n').find((line: string) => line.startsWith('ip=')) ?? 'ip=?';
      const elapsed = Date.now() - started;
      this.show('probe', `Probe: ${response.responseCode} ${ip} ${body.length} bytes ${elapsed} ms`,
        `Probe: ${response.responseCode} ${ip === 'ip=?' ? 'no ip' : 'ip present'} ${body.length} bytes ${elapsed} ms`);
    } catch (error) {
      this.show('probe', `Probe: failed ${(error as Error)?.message ?? 'unknown'} ${Date.now() - started} ms`);
    } finally {
      request.destroy();
    }
  }

  private run(action: () => Promise<void>): void {
    if (this.busy) {
      return;
    }
    this.busy = true;
    action().catch((error: Error) => {
      this.show('message', `Failed: ${error?.message ?? 'unknown'}`);
    }).finally(() => {
      this.busy = false;
    });
  }

  build() {
    Scroll() {
      Column({ space: 10 }) {
        Text('ProxyPane')
          .fontSize($r('app.float.page_text_font_size'))
          .fontWeight(FontWeight.Bold)
        Text(this.coreText).id('core-info').fontSize(14)
        Text(this.profileText).id('profile-text').fontSize(14)
        Button('Import profile').id('import-btn').onClick(() => this.run(() => this.importProfile()))
        Row({ space: 8 }) {
          TextInput({ placeholder: 'Subscription name', text: this.subName }).id('sub-name').width('32%')
            .onChange((value: string) => {
              this.subName = value;
            })
          TextInput({ placeholder: 'https://...', text: this.subUrl }).id('sub-url').width('44%')
            .onChange((value: string) => {
              this.subUrl = value;
            })
          Button('Add sub').id('sub-add-btn').onClick(() => this.run(() => this.addSubscription()))
        }
        ForEach(this.profiles, (item: ProfileMeta) => {
          Row({ space: 6 }) {
            Text(`${item.id === this.selectedProfileId ? '* ' : ''}${item.name} (${item.source}` +
              `${item.host.length > 0 ? ' ' + item.host : ''}, r${item.current?.rev ?? 0}, ${item.status})`)
              .fontSize(12)
              .layoutWeight(1)
            Button('Use').fontSize(11).onClick(() => this.run(() => this.selectProfile(item.id)))
            if (item.source === 'subscription') {
              Button('Refresh').fontSize(11).onClick(() => this.run(() => this.refreshSubscription(item.id)))
              if (item.status === 'url_unreadable') {
                Button('Fix URL').fontSize(11).onClick(() => this.run(() => this.updateSubscriptionUrl(item.id)))
              }
            }
            if (item.previous !== null) {
              Button('Rollback').fontSize(11).onClick(() => this.run(() => this.rollbackProfile(item.id)))
            }
            Button('Del').fontSize(11).onClick(() => this.run(() => this.deleteProfile(item.id)))
          }.width('95%')
        }, (item: ProfileMeta) => `${item.id}:${item.current?.rev ?? 0}:${item.previous?.rev ?? 0}:${item.status}:${item.host}`)
        Row({ space: 12 }) {
          Button('Connect').id('connect-btn').onClick(() => this.run(() => this.connectVpn()))
          Button('Disconnect').id('disconnect-btn').onClick(() => this.run(() => this.disconnectVpn()))
          Button('Pull logs').id('logs-btn').onClick(() => this.run(() => this.pullLogs()))
        }
        Text(this.serviceText).id('service-text').fontSize(14)
        Text(this.trafficText).id('traffic-text').fontSize(12)
        Text(this.messageText).id('message-text').fontSize(12)
        TextInput({ text: this.probeUrl }).id('probe-url').width('90%')
          .onChange((value: string) => {
            this.probeUrl = value;
          })
        Button('Fetch').id('probe-btn').onClick(() => this.run(() => this.probe()))
        Text(this.probeText).id('probe-text').fontSize(12)
        Text(this.logsText).id('logs-text').fontSize(11).maxLines(8)
      }
      .width('100%')
      .padding(16)
      .justifyContent(FlexAlign.Center)
    }
    .height('100%')
    .width('100%')
  }
}
