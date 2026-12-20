export interface SessionBusyFlags {
  connectBusy: boolean;
  stopBusy: boolean;
  switchingPolicy: boolean;
  policyRestarting: boolean;
}

// A policy write excludes other writes without dimming the VPN switch.
// Stop can preempt it until the controlled restart takes ownership.
export function sessionStopBlocked(flags: SessionBusyFlags): boolean {
  return flags.stopBusy || flags.policyRestarting;
}

export function sessionVisiblyBusy(flags: SessionBusyFlags): boolean {
  return flags.connectBusy || sessionStopBlocked(flags);
}

export function sessionCommandBusy(flags: SessionBusyFlags): boolean {
  return sessionVisiblyBusy(flags) || flags.switchingPolicy;
}

// Manual reconnect and reload fallback accept start admission. PolicySwitch
// owns the separate stop/start failure outcomes and Connected confirmation.
export async function restartSession(
  disconnect: () => Promise<boolean>,
  settle: () => Promise<void>,
  connect: () => Promise<boolean>
): Promise<boolean> {
  if (!await disconnect()) return false;
  await settle();
  return connect();
}

export class SessionOperationExecutor {
  private readonly getFlags: () => SessionBusyFlags;
  private readonly setConnectBusy: (busy: boolean) => void;
  private readonly setStopBusy: (busy: boolean) => void;

  constructor(
    getFlags: () => SessionBusyFlags,
    setConnectBusy: (busy: boolean) => void,
    setStopBusy: (busy: boolean) => void
  ) {
    this.getFlags = getFlags;
    this.setConnectBusy = setConnectBusy;
    this.setStopBusy = setStopBusy;
  }

  async runConnect(action: () => Promise<boolean>): Promise<boolean> {
    if (sessionCommandBusy(this.getFlags())) {
      return false;
    }
    this.setConnectBusy(true);
    try {
      return await action();
    } finally {
      this.setConnectBusy(false);
    }
  }

  async runDisconnect(action: () => Promise<boolean>): Promise<boolean> {
    if (sessionStopBlocked(this.getFlags())) {
      return false;
    }
    this.setStopBusy(true);
    try {
      return await action();
    } finally {
      this.setStopBusy(false);
    }
  }

  /** Owns the single busy guard across disconnect -> settle -> connect so reconnect never blocks itself. */
  async runReconnect(
    disconnect: () => Promise<boolean>,
    settle: () => Promise<void>,
    connect: () => Promise<boolean>
  ): Promise<boolean> {
    return this.runConnect((): Promise<boolean> => restartSession(disconnect, settle, connect));
  }
}
