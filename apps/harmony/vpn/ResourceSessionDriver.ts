import {
  Cancellation, PreparedSession, sameTunnelPlan, SessionDriver, SessionPolicy, SessionPreparation,
  SocketProtector, TunnelPlan
} from '@proxypane/contract';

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
    } finally {
      this.acquiring = false;
    }
  }

  async reload(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy): Promise<void> {
    if (this.acquiring || this.reloading || this.releasing !== undefined) {
      throw new Error('not_running');
    }
    const attempt = this.attempt;
    if (attempt === undefined || attempt.closing || attempt.coreStopped || attempt.tunFd < 0 ||
      cancellation.cancelled) {
      throw new Error('not_running');
    }
    if (typeof this.preparation.prepareReload !== 'function' ||
      typeof attempt.resources.core.reload !== 'function' ||
      attempt.plan === undefined) {
      throw new Error('reload_unsupported');
    }
    this.reloading = true;
    try {
      const prepared = await this.preparation.prepareReload(profileRef, cancellation, policy);
      this.checkCancellation(cancellation);
      if (!sameTunnelPlan(attempt.plan, prepared.plan)) {
        throw new Error('tunnel_plan_changed');
      }
      await attempt.resources.core.reload(attempt.tunFd, prepared.config, prepared.workDir, cancellation);
      this.checkCancellation(cancellation);
      const prepAny = this.preparation as { commitGlobalSelectorTag?: (tag: string) => void };
      if (typeof prepAny.commitGlobalSelectorTag === 'function' && prepared.globalSelectorTag !== undefined) {
        prepAny.commitGlobalSelectorTag(prepared.globalSelectorTag);
      }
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
