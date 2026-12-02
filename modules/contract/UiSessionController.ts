/** Single-owner session operation guards and online/selected profile identity separation. */

export interface SessionBusyFlags {
  connectBusy: boolean;
  stopBusy: boolean;
  switchingPolicy: boolean;
}

export interface OnlineSelectionIdentity {
  profileId: string;
  operationId: string;
}

export interface OnlineNodeSelectionOptions {
  groupId: string;
  nodeId: string;
  captured: OnlineSelectionIdentity;
  getCurrent: () => OnlineSelectionIdentity;
  selectNode: (groupId: string, nodeId: string) => Promise<void>;
  persist: (profileId: string, groupId: string, nodeId: string) => Promise<void>;
  onApplied?: (captured: OnlineSelectionIdentity) => Promise<void>;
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
    const flags = this.getFlags();
    if (flags.connectBusy || flags.stopBusy || flags.switchingPolicy) {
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
    const flags = this.getFlags();
    if (flags.stopBusy || flags.switchingPolicy) {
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
    const flags = this.getFlags();
    if (flags.connectBusy || flags.stopBusy || flags.switchingPolicy) {
      return false;
    }
    this.setConnectBusy(true);
    try {
      const stopped = await disconnect();
      if (!stopped) {
        return false;
      }
      await settle();
      return await connect();
    } finally {
      this.setConnectBusy(false);
    }
  }
}

export function canPersistOnlineSelection(
  captured: OnlineSelectionIdentity,
  current: OnlineSelectionIdentity
): boolean {
  return captured.profileId.length > 0 &&
    captured.profileId === current.profileId &&
    captured.operationId.length > 0 &&
    captured.operationId === current.operationId;
}

export function resolveOnlineProfileId(runningProfileId: string): string {
  return runningProfileId;
}

export async function executeOnlineNodeSelection(options: OnlineNodeSelectionOptions): Promise<boolean> {
  await options.selectNode(options.groupId, options.nodeId);
  if (!canPersistOnlineSelection(options.captured, options.getCurrent())) {
    return false;
  }
  await options.persist(options.captured.profileId, options.groupId, options.nodeId);
  if (options.onApplied !== undefined) {
    await options.onApplied(options.captured);
  }
  return true;
}
