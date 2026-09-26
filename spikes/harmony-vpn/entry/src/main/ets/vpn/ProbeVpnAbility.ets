import { Want } from '@kit.AbilityKit';
import { VpnExtensionAbility, vpnExtension } from '@kit.NetworkKit';
import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { parseTunEcho } from './TunEchoProbe';
import nativeProbe from 'libnativeprobe.so';
import {
  ProbeCommand, ProbeSnapshot, PROBE_BUNDLE, errorText, fresh, readCommand, validEpoch, writeSnapshot
} from './ProbeChannel';

interface DescriptorObservation {
  closed: boolean;
  detail: string;
}

interface NativeDescriptorSnapshot {
  version: number;
  fdFlags: number;
  fcntlErrno: number;
  statErrno: number;
  device: string;
  inode: string;
  character: boolean;
}

function validIdentity(value: string): boolean {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) &&
    (value.length < 20 || value <= '18446744073709551615');
}

function validErrno(value: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

function parseDescriptorObservation(raw: string): DescriptorObservation {
  if (typeof raw !== 'string' || raw.length < 2 || raw.length > 256) {
    throw new Error('Native descriptor observation size invalid');
  }
  const value = JSON.parse(raw) as NativeDescriptorSnapshot;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 7 ||
    value.version !== 2 || typeof value.fdFlags !== 'number' || !Number.isInteger(value.fdFlags) ||
    value.fdFlags < -1 || value.fdFlags > 2147483647 || !validErrno(value.fcntlErrno) ||
    !validErrno(value.statErrno) ||
    typeof value.character !== 'boolean' || typeof value.device !== 'string' || typeof value.inode !== 'string') {
    throw new Error('Native descriptor observation shape invalid');
  }
  if ((value.fdFlags >= 0) !== (value.fcntlErrno === 0)) {
    throw new Error('Native fcntl observation invalid');
  }
  let metadata: string;
  if (value.statErrno === 0) {
    if (!validIdentity(value.device) || !validIdentity(value.inode)) {
      throw new Error('Native fstat metadata invalid');
    }
    metadata = `fstat dev=${value.device},ino=${value.inode},char=${value.character}`;
  } else {
    if (value.device !== '' || value.inode !== '' || value.character) {
      throw new Error('Native failed fstat observation invalid');
    }
    metadata = `fstat errno=${value.statErrno}`;
  }
  const descriptor = value.fdFlags >= 0 ? `fcntl flags=${value.fdFlags}` : `fcntl errno=${value.fcntlErrno}`;
  // Separate observations are not atomic; an inconsistent result cannot confirm closure.
  const closed = value.fcntlErrno === 9 && value.statErrno === 9;
  const state = closed ? 'closed at observations' :
    (value.fdFlags >= 0 && value.statErrno !== 9 ? 'fd number open' : 'UNKNOWN');
  return {
    closed: closed,
    detail: `${state}; ${descriptor}; ${metadata}; no identity continuity proof`
  };
}

// Owns connection, create/destroy serialization and the original TUN descriptor.
// It never closes that descriptor separately; destroy semantics remain an experiment.
export default class ProbeVpnAbility extends VpnExtensionAbility {
  private connection: vpnExtension.VpnConnection | undefined = undefined;
  private epoch: string = '';
  private sequence: number = 1;
  private timer: number = -1;
  private creating: boolean = false;
  private stopping: boolean = false;
  private cleanupStarted: boolean = false;
  private fd: number = -1;
  private tunId: number = 0;
  private tun: string = '';
  private phase: string = 'creating';
  private detail: string = 'Extension onCreate';
  private snapshotLogged: boolean = false;

  onCreate(want: Want): void {
    hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=onCreate entered');
    const epoch = want.parameters?.probeEpoch;
    hilog.error(0x0000, 'VpnProbe',
      'diagnostic parameters=%{public}s epochType=%{public}s epochLength=%{public}d lowercase=%{public}s valid=%{public}s',
      `${want.parameters !== undefined}`, typeof epoch, typeof epoch === 'string' ? epoch.length : -1,
      `${typeof epoch === 'string' && epoch === epoch.toLowerCase()}`,
      `${typeof epoch === 'string' && validEpoch(epoch)}`);
    try {
      hilog.error(0x0000, 'VpnProbe', 'diagnostic filesDirMatchesApplication=%{public}s',
        `${this.context.filesDir === this.context.getApplicationContext().filesDir}`);
    } catch (error) {
      hilog.error(0x0000, 'VpnProbe', 'diagnostic context comparison failed code=%{public}d',
        (error as BusinessError).code);
    }
    if (typeof epoch !== 'string' || !validEpoch(epoch)) {
      hilog.error(0x0000, 'VpnProbe', 'Rejected missing/invalid bootstrap epoch');
      // Some first-authorization launches omit the supplied parameter. Read
      // the private command only to correlate a no-create receipt, never to
      // authorize TUN creation without the Want bootstrap identity.
      try {
        const command = readCommand(this.context.filesDir);
        if (command.action === 'start' && !fresh(command.issuedAt)) {
          throw new Error('No fresh start command for bootstrap rejection');
        }
        this.epoch = command.epoch;
        this.sequence = command.sequence;
        this.phase = 'stopped';
        this.detail = 'Bootstrap missing/invalid; no connection created. Stop this Extension, then explicitly request again.';
        this.publish();
      } catch (error) {
        hilog.error(0x0000, 'VpnProbe', 'Bootstrap rejection receipt unavailable: %{public}s',
          errorText(error as Error));
      }
      return;
    }
    this.epoch = epoch;
    try {
      hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=reading-command');
      const command = this.currentCommand();
      hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=command-validated action=%{public}s fresh=%{public}s',
        command.action, `${fresh(command.issuedAt)}`);
      this.sequence = command.sequence;
      if (command.action !== 'start' || !fresh(command.issuedAt)) {
        this.phase = 'stopped';
        this.detail = 'Late start rejected; no connection created';
        hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=late-start-rejected');
        this.publish();
        return;
      }
      this.connection = vpnExtension.createVpnConnection(this.context);
      hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=connection-object-created');
      this.timer = setInterval(() => this.tick(), 250);
      this.creating = true;
      this.publish();
      if (this.stopping) {
        this.creating = false;
        this.cleanup();
      } else {
        this.createTun();
      }
    } catch (error) {
      hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=bootstrap-failed code=%{public}d',
        (error as BusinessError).code);
      this.detail = 'Bootstrap rejected without TUN create: ' + errorText(error as Error);
      if (this.connection) {
        this.cleanup();
      } else {
        this.phase = 'stopped';
        this.publish();
      }
    }
  }

  private currentCommand(): ProbeCommand {
    const command = readCommand(this.context.filesDir);
    if (command.epoch !== this.epoch || command.sequence < this.sequence) {
      throw new Error('epoch/sequence mismatch');
    }
    return command;
  }

  private async createTun(): Promise<void> {
    // Never omit routes: an omitted route may create a default VPN route.
    const config: vpnExtension.VpnConfig = {
      addresses: [{ address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 }],
      routes: [{
        interface: 'vpn-tun',
        destination: { address: { address: '192.0.2.1', family: 1 }, prefixLength: 32 },
        gateway: { address: '0.0.0.0', family: 1 },
        hasGateway: false,
        isDefaultRoute: false
      }],
      trustedApplications: [PROBE_BUNDLE],
      mtu: 1400,
      isIPv4Accepted: true,
      isIPv6Accepted: false,
      isBlocking: false
    };
    try {
      const connection = this.connection;
      if (!connection) {
        throw new Error('connection missing');
      }
      this.fd = await connection.create(config);
      if (!Number.isInteger(this.fd) || this.fd < 0) {
        throw new Error('create returned invalid descriptor');
      }
      const command = this.currentCommand();
      this.sequence = command.sequence;
      if (this.stopping || command.action !== 'start' || !fresh(command.issuedAt)) {
        this.stopping = true;
        this.detail = 'Create completed after cancellation/lease expiry';
      } else {
        this.tunId = nativeProbe.tunEchoStart(this.fd, this.epoch);
        this.tun = nativeProbe.tunEchoSnapshot(this.tunId);
        parseTunEcho(this.tun);
        this.phase = 'created';
        this.detail = 'TUN echo ready (15 second bound); ' + this.inspectFd().detail;
      }
    } catch (error) {
      this.stopping = true;
      this.detail = 'Create/lease failed: ' + errorText(error as Error);
    } finally {
      this.creating = false;
      if (this.stopping) {
        this.cleanup();
      } else {
        this.publish();
      }
    }
  }

  private tick(): void {
    if (this.stopping) {
      return;
    }
    try {
      const command = this.currentCommand();
      this.sequence = command.sequence;
      if (command.action !== 'start' || !fresh(command.issuedAt)) {
        this.stopping = true;
        this.detail = command.action === 'stop' ? 'Stop command observed' : 'UI lease expired';
        this.cleanup();
      } else {
        if (this.tunId > 0) {
          this.tun = nativeProbe.tunEchoSnapshot(this.tunId);
          const engine = parseTunEcho(this.tun);
          if (engine.state !== 'running' || engine.error !== '') {
            throw new Error('TUN reader ended: ' + engine.error);
          }
        }
        this.publish();
      }
    } catch (error) {
      this.stopping = true;
      this.detail = 'Command/reader unavailable: ' + errorText(error as Error);
      this.cleanup();
    }
  }

  private inspectFd(): DescriptorObservation {
    if (this.fd < 0) {
      return { closed: false, detail: 'no descriptor returned' };
    }
    try {
      // Observe only in the owning Extension process; never dup or close the fd here.
      return parseDescriptorObservation(nativeProbe.inspectVpnFd(this.fd));
    } catch (error) {
      return { closed: false, detail: ('fd observation UNKNOWN: ' + errorText(error as Error)).slice(0, 120) };
    }
  }

  private async cleanup(): Promise<void> {
    if (this.cleanupStarted) {
      return;
    }
    this.stopping = true;
    this.phase = 'stopping';
    this.publish();
    if (this.creating) {
      return;
    }
    this.cleanupStarted = true;
    if (this.timer !== -1) {
      clearInterval(this.timer);
      this.timer = -1;
    }
    try {
      if (this.tunId > 0) {
        this.tun = await nativeProbe.tunEchoStop(this.tunId);
        const engine = parseTunEcho(this.tun);
        if (engine.activeWorkers !== 0 || !engine.duplicateClosed || !engine.wakeClosed) {
          throw new Error('Native reader release unconfirmed');
        }
      }
      // This observation follows Native join/close, before platform destroy.
      const before = this.inspectFd();
      if (this.connection) {
        await this.connection.destroy();
      }
      // A successful Promise is recorded separately from actual fd/system observations.
      const after = this.inspectFd();
      this.detail = `destroy resolved; before ${before.detail}; after ${after.detail}`.slice(0, 400);
      if (this.fd < 0 || after.closed) {
        this.fd = -1;
        this.connection = undefined;
        this.phase = 'stopped';
      } else {
        // A still-open/reused fd or unknown fcntl error cannot prove resource release.
        this.phase = 'cleanup-unconfirmed';
      }
    } catch (error) {
      this.phase = 'failed';
      this.detail = 'stop/destroy failed; resource state UNKNOWN: ' + errorText(error as Error);
    }
    this.publish();
  }

  private publish(): void {
    const value: ProbeSnapshot = {
      version: 1, epoch: this.epoch, sequence: this.sequence, observedAt: Date.now(),
      phase: this.phase, pid: process.pid, hasTun: this.fd >= 0, detail: this.detail, tun: this.tun
    };
    try {
      writeSnapshot(this.context.filesDir, value);
      if (!this.snapshotLogged) {
        this.snapshotLogged = true;
        hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=first-snapshot-written phase=%{public}s', this.phase);
      }
    } catch (error) {
      hilog.error(0x0000, 'VpnProbe', 'Snapshot failed: %{public}s', errorText(error as Error));
      // Fail closed if observations cannot be delivered; do not renew an unobservable TUN.
      if (!this.stopping && this.connection) {
        this.stopping = true;
        this.cleanup();
      }
    }
  }

  onDestroy(): void {
    this.stopping = true;
    this.detail = 'Extension onDestroy';
    this.cleanup();
  }
}
