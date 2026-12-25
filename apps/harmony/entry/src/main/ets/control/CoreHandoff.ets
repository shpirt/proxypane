import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { window } from '@kit.ArkUI';
import bridge from 'libproxypane.so';
import { CORE_ID } from '@proxypane/vpn';
import { UiSessionCoordinator } from '@proxypane/contract';

export function admitExtension(dir: string, launch: string): boolean {
  return bridge.coreHandoff(dir, 'admit', launch, '') === 'ok';
}

export function acknowledgeRelease(dir: string, launch: string): void {
  bridge.coreHandoff(dir, 'released', launch, '');
}

export class CoreHandoff {
  private busy: boolean = false;
  private cancelled: boolean = false;
  private pending: boolean = false;

  private readonly instance: string;

  constructor(instance: string) {
    this.instance = instance;
  }

  boot(dir: string): string {
    const result = bridge.coreHandoff(dir, 'boot', this.instance, '');
    if (result !== 'load') return result;
    // Only the incoming UI pays for first use. No transaction lock across the loader.
    if (!bridge.ensureBoundCore()) return 'core_load_failed';
    return bridge.coreHandoff(dir, 'commit', this.instance, '') === 'ok' ? 'ok' : 'commit_failed';
  }

  launchReadiness(dir: string): string {
    if (this.busy || this.pending || this.cancelled) return 'blocked';
    return bridge.coreHandoff(dir, 'ready', this.instance, '');
  }

  issueLaunch(dir: string): string {
    if (this.busy || this.pending) return '';
    const ticket = util.generateRandomUUID(true).toLowerCase();
    return bridge.coreHandoff(dir, 'launch', this.instance, ticket) === 'ok' ? ticket : '';
  }

  cancel(): void {
    this.cancelled = true;
  }

  async request(target: string, current: string, context: common.UIAbilityContext, bundle: string,
    session: UiSessionCoordinator, foreground: () => boolean): Promise<string> {
    if (target !== CORE_ID) return 'unsupported';
    if (target === current) return 'unchanged';
    if (this.busy || this.pending || !foreground()) return 'blocked';
    const op = util.generateRandomUUID(true).toLowerCase();
    const step = (action: string): string => bridge.coreHandoff(context.filesDir, action, this.instance, op);
    this.busy = true;
    this.cancelled = false;
    let saved = false;
    try {
      const main = await window.getLastWindow(context);
      const active = (): boolean => !this.cancelled && foreground() && main.isFocused();
      if (!active()) return 'cancelled';
      const online = session.isSessionConnected();
      if (online ? !session.canStopUi() : session.hasExistingVpnSession()) return 'busy';
      const begin = step(online ? 'stop' : 'offline');
      if (begin !== 'ok') return begin;
      saved = true;
      if (online && !await session.disconnectVpn()) return 'stop_failed';
      for (let i = 0; i < 100; i++) {
        if (!active()) return 'cancelled';
        const arm = step('arm');
        if (arm === 'ok') {
          context.getApplicationContext().restartApp({ bundleName: bundle, abilityName: 'EntryAbility' });
          // The call has no completion event. Never retry in this instance.
          this.pending = true;
          return 'requested';
        }
        if (arm !== 'waiting' && arm !== 'busy') return arm;
        await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 50); });
      }
      return 'exit_timeout';
    } catch (_error) {
      return 'rejected';
    } finally {
      if (saved && !this.pending && step('abort') !== 'ok') this.pending = true;
      this.busy = false;
    }
  }
}
