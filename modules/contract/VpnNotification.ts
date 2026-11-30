import { ServiceSnapshot } from './ControlProtocol';
import { ConnectionStatus } from './ControlSessionClient';
import { RoutingMode } from './RoutingPolicy';
import { formatRoutingModeLabel } from './UiFormat';

export const VPN_NOTIFICATION_ID = 1001;
export const VPN_NOTIFICATION_LABEL = 'proxypane_vpn';

export type NotificationPermission = 'unknown' | 'enabled' | 'denied' | 'unavailable';

export interface VpnNotificationContent {
  title: string;
  text: string;
  additionalText: string;
}

export interface VpnNotificationSpec {
  active: boolean;
  content?: VpnNotificationContent;
}

export interface NotificationPort {
  isEnabled(): Promise<boolean>;
  requestEnable(): Promise<boolean>;
  openSettings(): Promise<boolean>;
  publish(id: number, label: string, content: VpnNotificationContent): Promise<void>;
  cancel(id: number, label: string): Promise<void>;
}

export interface VpnNotificationState {
  permission: NotificationPermission;
  published: boolean;
  lastErrorCode: string;
}

const SAFE_CORE_ID = /^[a-z0-9._-]{1,32}$/i;

function sanitizeCoreLabel(coreId: string): string {
  const trimmed = coreId.trim();
  return SAFE_CORE_ID.test(trimmed) ? trimmed : 'vpn';
}

function cloneSpec(spec: VpnNotificationSpec): VpnNotificationSpec {
  if (!spec.active || spec.content === undefined) {
    return { active: false };
  }
  return {
    active: true,
    content: {
      title: spec.content.title,
      text: spec.content.text,
      additionalText: spec.content.additionalText
    }
  };
}

function contentKey(content: VpnNotificationContent): string {
  return `${content.title}\u0000${content.text}\u0000${content.additionalText}`;
}

export function projectVpnNotification(
  status: ConnectionStatus,
  snapshot: ServiceSnapshot | undefined,
  coreId: string,
  routingMode: RoutingMode
): VpnNotificationSpec {
  if (status === 'service_ended') {
    return { active: false };
  }
  const safeCore = sanitizeCoreLabel(coreId);
  if (status === 'syncing') {
    return {
      active: true,
      content: {
        title: 'ProxyPane VPN',
        text: '状态待同步（正在重连）',
        additionalText: safeCore
      }
    };
  }
  if (status === 'connecting') {
    return {
      active: true,
      content: {
        title: 'ProxyPane VPN',
        text: '正在连接 VPN',
        additionalText: safeCore
      }
    };
  }
  if (status === 'connected' && snapshot !== undefined && snapshot.phase === 'session') {
    const state = snapshot.session.state;
    if (state === 'Connected') {
      return {
        active: true,
        content: {
          title: 'ProxyPane VPN',
          text: `已连接 · ${formatRoutingModeLabel(routingMode)}`,
          additionalText: safeCore
        }
      };
    }
    if (state === 'Starting') {
      return {
        active: true,
        content: {
          title: 'ProxyPane VPN',
          text: '正在启动 VPN',
          additionalText: safeCore
        }
      };
    }
    if (state === 'Stopping') {
      return {
        active: true,
        content: {
          title: 'ProxyPane VPN',
          text: '正在断开 VPN',
          additionalText: safeCore
        }
      };
    }
  }
  return { active: false };
}

export class VpnNotificationController {
  private readonly port: NotificationPort;
  private readonly onStateChange: ((state: VpnNotificationState) => void) | undefined;
  private disposed: boolean = false;
  private permission: NotificationPermission = 'unknown';
  private lastPublishedKey: string = '';
  private hasReconciledCancel: boolean = false;
  private desired: VpnNotificationSpec = { active: false };
  private lastErrorCode: string = '';
  private draining: boolean = false;
  private dirty: boolean = false;
  private pendingDrain: Promise<void> | undefined = undefined;
  private permissionBusy: boolean = false;

  constructor(port: NotificationPort, onStateChange?: (state: VpnNotificationState) => void) {
    this.port = port;
    this.onStateChange = onStateChange;
  }

  snapshot(): VpnNotificationState {
    return {
      permission: this.permission,
      published: this.lastPublishedKey.length > 0,
      lastErrorCode: this.lastErrorCode
    };
  }

  sync(spec: VpnNotificationSpec): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    this.desired = cloneSpec(spec);
    this.dirty = true;
    return this.ensureDrain();
  }

  async refreshPermission(): Promise<NotificationPermission> {
    if (this.disposed) {
      return this.permission;
    }
    await this.queryPermissionInternal();
    this.emitState();
    if (!this.disposed && this.permission === 'enabled' && this.desired.active) {
      this.dirty = true;
      await this.ensureDrain();
    }
    return this.permission;
  }

  async reconcileStartup(spec: VpnNotificationSpec): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.queryPermissionInternal();
    this.emitState();
    await this.sync(spec);
  }

  async requestEnable(): Promise<NotificationPermission> {
    if (this.disposed || this.permissionBusy) {
      return this.permission;
    }
    this.permissionBusy = true;
    try {
      let enabled = false;
      try {
        enabled = await this.port.isEnabled();
      } catch (_error) {
        enabled = false;
      }
      if (!enabled) {
        try {
          enabled = await this.port.requestEnable();
          this.permission = enabled ? 'enabled' : 'denied';
          this.lastErrorCode = '';
        } catch (_error) {
          this.permission = 'unavailable';
          this.lastErrorCode = 'notification_request_failed';
        }
      } else {
        this.permission = 'enabled';
        this.lastErrorCode = '';
      }
      this.emitState();
      if (!this.disposed && this.permission === 'enabled' && this.desired.active) {
        this.dirty = true;
        await this.ensureDrain();
      }
      return this.permission;
    } finally {
      this.permissionBusy = false;
    }
  }

  async openSettings(): Promise<NotificationPermission> {
    if (this.disposed || this.permissionBusy) {
      return this.permission;
    }
    this.permissionBusy = true;
    try {
      try {
        const enabled = await this.port.openSettings();
        this.permission = enabled ? 'enabled' : 'denied';
        this.lastErrorCode = '';
      } catch (_error) {
        this.lastErrorCode = 'notification_settings_failed';
      }
      this.emitState();
      if (!this.disposed && this.permission === 'enabled' && this.desired.active) {
        this.dirty = true;
        await this.ensureDrain();
      }
      return this.permission;
    } finally {
      this.permissionBusy = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.dirty = false;
  }

  private emitState(): void {
    if (!this.disposed && this.onStateChange !== undefined) {
      this.onStateChange(this.snapshot());
    }
  }

  private async queryPermissionInternal(): Promise<void> {
    try {
      const enabled = await this.port.isEnabled();
      this.permission = enabled ? 'enabled' : 'denied';
      if (this.lastErrorCode === 'notification_query_failed') {
        this.lastErrorCode = '';
      }
    } catch (_error) {
      this.permission = 'unavailable';
      this.lastErrorCode = 'notification_query_failed';
    }
  }

  private ensureDrain(): Promise<void> {
    if (this.pendingDrain !== undefined) {
      return this.pendingDrain;
    }
    this.draining = true;
    this.pendingDrain = this.drainLoop().finally(() => {
      this.draining = false;
      this.pendingDrain = undefined;
    });
    return this.pendingDrain;
  }

  private async drainLoop(): Promise<void> {
    while (this.dirty && !this.disposed) {
      const target = cloneSpec(this.desired);
      this.dirty = false;
      if (!target.active || target.content === undefined) {
        if (this.lastPublishedKey.length > 0 || !this.hasReconciledCancel) {
          try {
            await this.port.cancel(VPN_NOTIFICATION_ID, VPN_NOTIFICATION_LABEL);
            this.lastPublishedKey = '';
            this.hasReconciledCancel = true;
            this.lastErrorCode = '';
          } catch (_error) {
            this.lastErrorCode = 'notification_cancel_failed';
          }
          this.emitState();
        }
        continue;
      }

      if (this.permission === 'unknown') {
        await this.queryPermissionInternal();
      }
      if (this.disposed || this.dirty) {
        continue;
      }
      if (this.permission !== 'enabled') {
        this.emitState();
        continue;
      }

      const key = contentKey(target.content);
      if (key !== this.lastPublishedKey) {
        try {
          await this.port.publish(VPN_NOTIFICATION_ID, VPN_NOTIFICATION_LABEL, target.content);
          this.lastPublishedKey = key;
          this.hasReconciledCancel = true;
          this.lastErrorCode = '';
        } catch (_error) {
          this.lastErrorCode = 'notification_publish_failed';
        }
        this.emitState();
      }
    }
  }
}
