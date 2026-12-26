import {
  Cancellation, CoreResource, diagnosticCode, isBundleName, LogMode, PreparedReload, PreparedSession, SessionPolicy,
  SessionPreparation, SocketProtector, TunnelPlan, TunnelResource
} from '@proxypane/contract';
import { NativeCoreResource, NativeSessionBinding } from './NativeCoreResource';
import { ReloadError } from './ResourceSessionDriver';
import { DerivationError, deriveProfile } from './CoreSelection';

/** Reads one immutable profile revision (ProfileReader.readBody of modules/profile-store). */
export interface ProfileSource {
  readBody(profileRef: string): Promise<string>;
}

/** Resolves (creating when missing) the core working directory owned by the referenced profile. */
export interface CoreDirectories {
  workDir(profileRef: string): Promise<string>;
}

/** Builds the platform tunnel for a checked plan; must not create a VPN until open(). */
export type TunnelFactory = (plan: TunnelPlan) => TunnelResource;

function failureCode(error: Object): string {
  if (error instanceof DerivationError) {
    // Snapshot codes allow [a-z0-9_:.-] and 64 characters: 'outbounds[2].x' becomes 'outbounds.2.x'.
    return diagnosticCode(`profile_${error.code}`.replace(/\[([0-9]+)\]/g, '.$1').replace(/[$+]/g, '_').slice(0, 64));
  }
  const code = (error as Record<string, Object>)['code'];
  // StoreError codes (key_unavailable, integrity, not_found, invalid_argument, ...).
  return typeof code === 'string' ? diagnosticCode(`store_${code}`) : 'prepare_failed';
}

/** Records the first failing stage; raw platform and core errors stay out of snapshots. */
class StageTunnel implements TunnelResource {
  constructor(private readonly inner: TunnelResource, private readonly record: (code: string) => void) {}

  async open(): Promise<number> {
    try {
      return await this.inner.open();
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      this.record(msg === 'vpn_conflict' ? 'vpn_conflict' : 'tunnel_open_failed');
      throw error as Error;
    }
  }

  protect(fd: number): Promise<void> {
    return this.inner.protect(fd);
  }

  close(): Promise<void> {
    return this.inner.close();
  }
}

class StageCore implements CoreResource {
  constructor(private readonly inner: CoreResource, private readonly record: (code: string) => void) {}

  async start(tunFd: number, cancellation: Cancellation, protector: SocketProtector): Promise<void> {
    try {
      await this.inner.start(tunFd, cancellation, protector);
    } catch (error) {
      if (!cancellation.cancelled) {
        const code = (error as Record<string, Object>)?.['code'];
        this.record(code === 'core_load_failed' ? 'core_load_failed' : 'core_start_failed');
      }
      throw error as Error;
    }
  }

  stop(): Promise<void> {
    return this.inner.stop();
  }

  drainCallbacks(): Promise<void> {
    return this.inner.drainCallbacks();
  }

  reload(tunFd: number, config: string, workDir: string, cancellation: Cancellation): Promise<void> {
    if (typeof this.inner.reload !== 'function') {
      return Promise.reject(new Error('reload_unsupported'));
    }
    return this.inner.reload(tunFd, config, workDir, cancellation);
  }

  applyPolicy(policy: SessionPolicy, globalSelectorTag: string, cancellation?: Cancellation): Promise<void> {
    if (typeof this.inner.applyPolicy !== 'function') {
      return Promise.resolve();
    }
    return this.inner.applyPolicy(policy, globalSelectorTag, cancellation);
  }
}

/** The production SessionPreparation: read the referenced revision, derive the plan and core
 * configuration, and hand back unopened owners. Acquires no VPN, core, socket or timer; the only
 * side effect is the profile's core working directory (ADR 0009, item 6).
 */
export class ProfilePreparation implements SessionPreparation {
  private activeMode?: LogMode;
  private failure: string = '';
  private derivedNotes: string[] = [];
  private derivedGlobalSelectorTag: string = '';
  private sharedGlobalSelector: boolean = false;

  private readonly selfBundle: string;

  constructor(private readonly source: ProfileSource, private readonly directories: CoreDirectories,
    private readonly tunnels: TunnelFactory, private readonly binding: NativeSessionBinding, selfBundle: string,
    private readonly initializeNetwork?: () => Promise<boolean>) {
    if (!isBundleName(selfBundle)) {
      throw new Error('invalid_self_bundle');
    }
    this.selfBundle = selfBundle;
  }

  /** Diagnostic code of the first failure in this process ('' when none). */
  failureReason(): string {
    return this.failure;
  }

  /** Profile fields replaced by platform-owned values in the last derivation. */
  notes(): string[] {
    return this.derivedNotes.slice();
  }

  globalSelectorTag(scope: 'shared' | 'any' = 'any'): string {
    return scope === 'shared' && !this.sharedGlobalSelector ? '' : this.derivedGlobalSelectorTag;
  }

  async prepare(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy): Promise<PreparedSession> {
    try {
      const body = await this.source.readBody(profileRef);
      if (cancellation.cancelled) {
        throw new Error('cancelled');
      }
      const derived = deriveProfile(body, policy, this.selfBundle);
      this.derivedNotes = derived.notes;
      this.commitGlobalSelectorTag(derived.globalSelectorTag, derived.sharedGlobalSelector);
      const workDir = await this.directories.workDir(profileRef);
      if (cancellation.cancelled) {
        throw new Error('cancelled');
      }
      const record = (code: string): void => this.record(code);
      return {
        tunnel: new StageTunnel(this.tunnels(derived.plan), record),
        core: new StageCore(new NativeCoreResource(this.binding, derived.config, workDir, this.initializeNetwork), record),
        plan: derived.plan,
        globalSelectorTag: derived.globalSelectorTag,
        logMode: derived.logMode
      };
    } catch (error) {
      if (!cancellation.cancelled) {
        this.record(failureCode(error as Object));
      }
      throw error as Error;
    }
  }

  /** Non-destructive preparation for in-session core reload; never mutates failure/notes/tag until committed. */
  async prepareReload(profileRef: string, cancellation: Cancellation,
    policy?: SessionPolicy): Promise<PreparedReload> {
    try {
      const body = await this.source.readBody(profileRef);
      if (cancellation.cancelled) {
        throw new Error('cancelled');
      }
      const derived = deriveProfile(body, policy, this.selfBundle);
      const workDir = await this.directories.workDir(profileRef);
      if (cancellation.cancelled) {
        throw new Error('cancelled');
      }
      return {
        plan: derived.plan,
        config: derived.config,
        workDir: workDir,
        profileDnsStrategy: derived.profileDnsStrategy,
        globalSelectorTag: derived.globalSelectorTag,
        sharedGlobalSelector: derived.sharedGlobalSelector,
        logMode: derived.logMode
      };
    } catch (error) {
      if (cancellation.cancelled || (error instanceof Error && error.message === 'cancelled')) {
        throw error as Error;
      }
      if (error instanceof ReloadError) {
        throw error;
      }
      throw new ReloadError(failureCode(error as Object), true);
    }
  }

  commitLogMode(mode?: LogMode): void {
    this.activeMode = mode;
  }

  logMode(): LogMode | undefined {
    return this.activeMode;
  }

  commitGlobalSelectorTag(tag: string, shared: boolean): void {
    this.derivedGlobalSelectorTag = tag;
    this.sharedGlobalSelector = shared;
  }

  private record(code: string): void {
    if (this.failure === '') {
      this.failure = code;
    }
  }
}
