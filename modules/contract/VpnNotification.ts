import { tr } from './Localization';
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
  permissionBusy: boolean;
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
        text: tr('sync_reconnecting'),
        additionalText: safeCore
      }
    };
  }
  if (status === 'connecting') {
    return {
      active: true,
      content: {
        title: 'ProxyPane VPN',
        text: tr('connecting_to_vpn'),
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
          text: tr('connected_mode', [String(formatRoutingModeLabel(routingMode))]),
          additionalText: safeCore
        }
      };
    }
    if (state === 'Starting') {
      return {
        active: true,
        content: {
          title: 'ProxyPane VPN',
          text: tr('starting_vpn'),
          additionalText: safeCore
        }
      };
    }
    if (state === 'Stopping') {
      return {
        active: true,
        content: {
          title: 'ProxyPane VPN',
          text: tr('disconnecting_vpn'),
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
  private needsCancel: boolean = true;
  private desired: VpnNotificationSpec = { active: false };
  private lastErrorCode: string = '';
  private dirty: boolean = false;
  private pendingDrain: Promise<void> | undefined = undefined;
  private permissionBusy: boolean = false;
  private pendingRead: Promise<NotificationPermission> | undefined = undefined;
  private permissionRevision: number = 0;

  constructor(port: NotificationPort, onStateChange?: (state: VpnNotificationState) => void) {
    this.port = port;
    this.onStateChange = onStateChange;
  }

  snapshot(): VpnNotificationState {
    return {
      permission: this.permission,
      permissionBusy: this.permissionBusy,
      published: this.lastPublishedKey.length > 0,
      lastErrorCode: this.lastErrorCode
    };
  }

  async sync(spec: VpnNotificationSpec): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.desired = cloneSpec(spec);
    if (this.desired.active && this.permission === 'unknown') {
      await this.refreshPermission();
      return;
    }
    await this.scheduleDrain();
  }

  async reconcileStartup(spec: VpnNotificationSpec): Promise<void> {
    if (this.disposed) {
      return;
    }
    // Record the target before any await. A stop must not wait for a permission read.
    this.desired = cloneSpec(spec);
    if (this.desired.active) {
      await this.refreshPermission();
    } else {
      await Promise.all([this.scheduleDrain(), this.refreshPermission()]);
    }
  }

  refreshPermission(): Promise<NotificationPermission> {
    if (this.disposed || this.permissionBusy) {
      return Promise.resolve(this.permission);
    }
    if (this.pendingRead === undefined) {
      this.pendingRead = this.readPermission(this.permissionRevision);
    }
    return this.pendingRead;
  }

  requestEnable(): Promise<NotificationPermission> {
    return this.changePermission(false);
  }

  openSettings(): Promise<NotificationPermission> {
    return this.changePermission(true);
  }

  dispose(): void {
    this.disposed = true;
    this.dirty = false;
    this.pendingRead = undefined;
  }

  private emitState(): void {
    if (!this.disposed && this.onStateChange !== undefined) {
      this.onStateChange(this.snapshot());
    }
  }

  private setPermission(enabled: boolean): void {
    this.permission = enabled ? 'enabled' : 'denied';
    if (!enabled) {
      // A later grant must republish unchanged content, even without a session event.
      this.lastPublishedKey = '';
    }
  }

  private async checkEnabled(): Promise<boolean | undefined> {
    try {
      return await this.port.isEnabled();
    } catch (_error) {
      return undefined;
    }
  }

  private async readPermission(revision: number): Promise<NotificationPermission> {
    const enabled = await this.checkEnabled();
    if (this.disposed || revision !== this.permissionRevision) {
      return this.permission;
    }
    this.pendingRead = undefined;
    if (enabled === undefined) {
      this.permission = 'unavailable';
      this.lastErrorCode = 'notification_query_failed';
    } else {
      this.setPermission(enabled);
      if (this.lastErrorCode === 'notification_query_failed' || this.lastErrorCode === 'notification_request_failed' ||
        this.lastErrorCode === 'notification_settings_failed') {
        this.lastErrorCode = '';
      }
    }
    this.emitState();
    await this.publishIfEnabled();
    return this.permission;
  }

  private async changePermission(settings: boolean): Promise<NotificationPermission> {
    if (this.disposed || this.permissionBusy) {
      return this.permission;
    }
    this.permissionBusy = true;
    this.permissionRevision++;
    this.pendingRead = undefined;
    this.emitState();
    try {
      // An explicit request may still prompt when the preliminary check failed.
      let enabled = !settings && await this.checkEnabled() === true;
      if (this.disposed) {
        return this.permission;
      }
      if (!enabled) {
        enabled = settings ? await this.port.openSettings() : await this.port.requestEnable();
      }
      if (!this.disposed) {
        this.setPermission(enabled);
        this.lastErrorCode = '';
      }
    } catch (_error) {
      if (!this.disposed) {
        if (!settings) {
          this.permission = 'unavailable';
        }
        this.lastErrorCode = settings ? 'notification_settings_failed' : 'notification_request_failed';
      }
    } finally {
      this.permissionBusy = false;
      this.emitState();
    }
    await this.publishIfEnabled();
    return this.permission;
  }

  private async publishIfEnabled(): Promise<void> {
    if (!this.disposed && this.permission === 'enabled' && this.desired.active) {
      await this.scheduleDrain();
    }
  }

  private scheduleDrain(): Promise<void> {
    this.dirty = true;
    if (this.pendingDrain === undefined) {
      // Install the owner before calling the port, and include changes queued as the loop exits.
      this.pendingDrain = Promise.resolve().then(() => this.drainLoop()).finally(async (): Promise<void> => {
        this.pendingDrain = undefined;
        if (this.dirty && !this.disposed) {
          await this.scheduleDrain();
        }
      });
    }
    return this.pendingDrain;
  }

  private async drainLoop(): Promise<void> {
    while (this.dirty && !this.disposed) {
      const target = cloneSpec(this.desired);
      this.dirty = false;
      if (!target.active || target.content === undefined) {
        if (this.needsCancel) {
          try {
            await this.port.cancel(VPN_NOTIFICATION_ID, VPN_NOTIFICATION_LABEL);
            this.lastPublishedKey = '';
            this.needsCancel = false;
            this.lastErrorCode = '';
          } catch (_error) {
            this.lastErrorCode = 'notification_cancel_failed';
          }
          this.emitState();
        }
        continue;
      }

      if (this.permission !== 'enabled') {
        continue;
      }

      const key = contentKey(target.content);
      if (key !== this.lastPublishedKey) {
        try {
          const revision = this.permissionRevision;
          await this.port.publish(VPN_NOTIFICATION_ID, VPN_NOTIFICATION_LABEL, target.content);
          this.lastPublishedKey = revision === this.permissionRevision && this.permission === 'enabled' ? key : '';
          this.needsCancel = true;
          this.lastErrorCode = '';
        } catch (_error) {
          this.lastErrorCode = 'notification_publish_failed';
        }
        this.emitState();
      }
    }
  }
}
