import {
  Cancellation, DnsStrategy, PreparedReload, PreparedSession, sameTunnelPlan, SessionChangeResult, SessionDriver,
  SessionPolicy, SessionPreparation, SocketProtector, TunnelPlan
} from '@proxypane/contract';

/** Structured reload error carrying a sanitized code and whether the active session remains intact. */
export class ReloadError extends Error {
  readonly code: string;
  readonly nonDestructive: boolean;

  constructor(code: string, nonDestructive: boolean) {
    super(code);
    this.name = 'ReloadError';
    this.code = code;
    this.nonDestructive = nonDestructive;
  }

  /** Legacy drivers may propagate a raw bridge rejection instead of a structured failure. */
  static fromCore(error: unknown): ReloadError {
    if (error instanceof ReloadError) {
      return error;
    }
    const code = reloadErrorCode(error) || 'reload_failed';
    return new ReloadError(code, NON_DESTRUCTIVE_CORE_RELOAD_CODES.has(code));
  }
}

const NON_DESTRUCTIVE_CORE_RELOAD_CODES = new Set<string>([
  'busy',
  'cancelled',
  'stale_operation',
  'invalid_config',
  'not_running',
  'invalid_argument',
  'allocation_failed',
  'reload_unsupported',
  'work_unavailable'
]);

function effectiveDns(policy: SessionPolicy, profileDns?: DnsStrategy): DnsStrategy | undefined {
  return policy.dnsStrategy === 'profile' ? profileDns : policy.dnsStrategy;
}

function reloadErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code === 'string' && code.length > 0) {
    return code;
  }
  const message = (error as Error | undefined)?.message;
  return typeof message === 'string' ? message : '';
}

class Attempt {
  closing: boolean = false;
  coreStopped: boolean = false;
  callbacksDrained: boolean = false;
  tunFd: number = -1;
  plan: TunnelPlan | undefined;
  protects: number = 0;
  protectsDrained: Promise<void> = Promise.resolve();
  notifyDrained: (() => void) | undefined;
  constructor(readonly resources: PreparedSession, readonly cancellation: Cancellation) {
    this.plan = resources.plan;
  }
}

class AttemptProtector implements SocketProtector {
  constructor(private readonly driver: ResourceSessionDriver, private readonly attempt: Attempt) {}
  protect(fd: number): Promise<void> {
    return this.driver.protect(this.attempt, fd);
  }
}

/** Only the coordinator may start/release this driver, on the Extension event loop. */
export class ResourceSessionDriver implements SessionDriver {
  private attempt: Attempt | undefined;
  private acquiring: boolean = false;
  private reloading: boolean = false;
  private releasing: Promise<void> | undefined;

  constructor(private readonly preparation: SessionPreparation) {}

  async start(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy): Promise<void> {
    if (this.acquiring || this.reloading || this.attempt !== undefined || this.releasing !== undefined) {
      throw new Error('resources_busy');
    }
    this.acquiring = true;
    try {
      this.checkCancellation(cancellation);
      const resources = await this.preparation.prepare(profileRef, cancellation, policy);
      const attempt = new Attempt(resources, cancellation);
      this.attempt = attempt; // Retain the owners even if cancellation arrived during preparation.
      this.checkCancellation(cancellation);
      const fd = await resources.tunnel.open();
      if (!Number.isInteger(fd) || fd < 0 || fd > 2147483647) {
        throw new Error('invalid_tun_fd');
      }
      attempt.tunFd = fd;
      this.checkCancellation(cancellation);
      await resources.core.start(fd, cancellation, new AttemptProtector(this, attempt));
      this.checkCancellation(cancellation);
      if (policy !== undefined && typeof resources.core.applyPolicy === 'function') {
        await resources.core.applyPolicy(policy, resources.globalSelectorTag ?? '', cancellation);
        this.checkCancellation(cancellation);
      }
      this.preparation.commitLogMode?.(resources.logMode);
    } finally {
      this.acquiring = false;
    }
  }

  async reload(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy,
    currentPolicy?: SessionPolicy): Promise<SessionChangeResult> {
    if (cancellation.cancelled) {
      throw new Error('cancelled');
    }
    if (this.acquiring || this.reloading || this.releasing !== undefined) {
      throw new ReloadError('not_running', true);
    }
    const attempt = this.attempt;
    if (attempt === undefined || attempt.closing || attempt.coreStopped || attempt.tunFd < 0) {
      throw new ReloadError('not_running', true);
    }
    if (typeof this.preparation.prepareReload !== 'function' || attempt.plan === undefined) {
      return 'rebuild';
    }
    this.reloading = true;
    try {
      let prepared: PreparedReload;
      try {
        prepared = await this.preparation.prepareReload(profileRef, cancellation, policy);
      } catch (error) {
        if (cancellation.cancelled || (error instanceof Error && error.message === 'cancelled')) {
          throw error as Error;
        }
        if (error instanceof ReloadError) {
          throw error;
        }
        const code = reloadErrorCode(error);
        throw new ReloadError(code.length > 0 ? code : 'prepare_failed', true);
      }
      this.checkCancellation(cancellation);
      if (!sameTunnelPlan(attempt.plan, prepared.plan)) {
        return 'rebuild';
      }
      // The coordinator supplies a live policy only for this same immutable revision.
      if (currentPolicy !== undefined && policy !== undefined &&
        policy.routingMode === currentPolicy.routingMode &&
        (policy.routingMode !== 'global' || policy.globalOutbound === currentPolicy.globalOutbound ||
          (prepared.sharedGlobalSelector === true && !policy.globalOutbound) ||
          (prepared.globalSelectorTag === '' && !currentPolicy.globalOutbound)) &&
        effectiveDns(policy, prepared.profileDnsStrategy) === effectiveDns(currentPolicy, prepared.profileDnsStrategy)) {
        return 'unchanged';
      }
      if (typeof attempt.resources.core.reload !== 'function') {
        return 'rebuild';
      }
      try {
        await attempt.resources.core.reload(attempt.tunFd, prepared.config, prepared.workDir, cancellation);
      } catch (error) {
        if (cancellation.cancelled || (error instanceof Error && error.message === 'cancelled')) {
          throw error as Error;
        }
        const failure = ReloadError.fromCore(error);
        if (failure.code === 'reload_unsupported' && failure.nonDestructive) {
          return 'rebuild';
        }
        throw failure;
      }
      this.checkCancellation(cancellation);
      try {
        if (policy !== undefined && typeof attempt.resources.core.applyPolicy === 'function') {
          await attempt.resources.core.applyPolicy(policy, prepared.globalSelectorTag ?? '', cancellation);
          this.checkCancellation(cancellation);
        }
        this.preparation.commitLogMode?.(prepared.logMode);
        if (prepared.globalSelectorTag !== undefined) {
          this.preparation.commitGlobalSelectorTag?.(prepared.globalSelectorTag, prepared.sharedGlobalSelector === true);
        }
      } catch (error) {
        if (cancellation.cancelled) {
          throw error as Error;
        }
        // The old core is already gone. Even a preflight-style error here is destructive.
        throw new ReloadError(reloadErrorCode(error) || 'policy_apply_failed', false);
      }
      return 'applied';
    } finally {
      this.reloading = false;
    }
  }

  private checkCancellation(cancellation: Cancellation): void {
    if (cancellation.cancelled) {
      throw new Error('cancelled');
    }
  }

  /** Internal callback entry. The captured attempt prevents old callbacks reaching a new VPN. */
  async protect(attempt: Attempt, fd: number): Promise<void> {
    if (this.attempt !== attempt || attempt.closing || attempt.cancellation.cancelled) {
      throw new Error('protection_closed');
    }
    if (!Number.isInteger(fd) || fd < 0 || fd > 2147483647) {
      throw new Error('invalid_protect_fd');
    }
    if (attempt.protects === 0) {
      attempt.protectsDrained = new Promise<void>((resolve) => { attempt.notifyDrained = resolve; });
    }
    attempt.protects++;
    try {
      await attempt.resources.tunnel.protect(fd);
      // A platform success after stop is not permission for the core to send.
      if (attempt.closing || attempt.cancellation.cancelled) {
        throw new Error('protection_closed');
      }
    } finally {
      attempt.protects--;
      if (attempt.protects === 0 && attempt.notifyDrained !== undefined) {
        attempt.notifyDrained();
        attempt.notifyDrained = undefined;
      }
    }
  }

  release(): Promise<void> {
    if (this.releasing !== undefined) {
      return this.releasing;
    }
    if (this.acquiring || this.reloading) {
      return Promise.reject(new Error('acquisition_pending'));
    }
    const attempt = this.attempt;
    if (attempt === undefined) {
      return Promise.resolve();
    }
    attempt.closing = true;
    this.releasing = this.releaseAttempt(attempt).finally(() => { this.releasing = undefined; });
    return this.releasing;
  }

  private async releaseAttempt(attempt: Attempt): Promise<void> {
    if (!attempt.coreStopped) {
      await attempt.resources.core.stop();
      attempt.coreStopped = true;
    }
    await attempt.protectsDrained;
    if (!attempt.callbacksDrained) {
      await attempt.resources.core.drainCallbacks();
      attempt.callbacksDrained = true;
    }
    await attempt.resources.tunnel.close();
    this.attempt = undefined; // No restart permission until every owner confirmed release.
  }
}
