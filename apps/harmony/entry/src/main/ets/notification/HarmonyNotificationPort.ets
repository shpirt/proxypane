import { common, Want, wantAgent, WantAgent } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import { NotificationPort, VpnNotificationContent } from '@proxypane/contract';

const ENTRY_ABILITY = 'EntryAbility';
const NOTIFICATION_DISABLED = 1600004;
const NOTIFICATION_NOT_FOUND = 1600007;

export class HarmonyNotificationPort implements NotificationPort {
  private readonly context: common.UIAbilityContext;
  private readonly bundleName: string;
  private cachedAgent: WantAgent | undefined = undefined;

  constructor(context: common.UIAbilityContext, bundleName: string) {
    this.context = context;
    this.bundleName = bundleName;
  }

  async isEnabled(): Promise<boolean> {
    return await notificationManager.isNotificationEnabled();
  }

  async requestEnable(): Promise<boolean> {
    try {
      await notificationManager.requestEnableNotification(this.context);
      return await notificationManager.isNotificationEnabled();
    } catch (error) {
      const code = (error as BusinessError)?.code;
      if (code === NOTIFICATION_DISABLED) {
        return false;
      }
      throw new Error(`notification_enable_failed_${code ?? 'unknown'}`);
    }
  }

  async openSettings(): Promise<boolean> {
    const setting = await notificationManager.openNotificationSettingsWithResult(this.context);
    if (typeof setting?.notificationEnabled === 'boolean') {
      return setting.notificationEnabled;
    }
    return await notificationManager.isNotificationEnabled();
  }

  async publish(id: number, label: string, content: VpnNotificationContent): Promise<void> {
    const agent = await this.ensureWantAgent(id);
    const request: notificationManager.NotificationRequest = {
      id: id,
      label: label,
      notificationSlotType: notificationManager.SlotType.CONTENT_INFORMATION,
      tapDismissed: false,
      isAlertOnce: true,
      wantAgent: agent,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title: content.title,
          text: content.text,
          additionalText: content.additionalText
        }
      }
    };
    await notificationManager.publish(request);
  }

  async cancel(id: number, label: string): Promise<void> {
    try {
      await notificationManager.cancel(id, label);
    } catch (error) {
      const code = (error as BusinessError)?.code;
      if (code === NOTIFICATION_NOT_FOUND) {
        return;
      }
      throw new Error(`notification_cancel_failed_${code ?? 'unknown'}`);
    }
  }

  private async ensureWantAgent(requestCode: number): Promise<WantAgent | undefined> {
    if (this.cachedAgent !== undefined) {
      return this.cachedAgent;
    }
    const want: Want = { bundleName: this.bundleName, abilityName: ENTRY_ABILITY };
    const info: wantAgent.WantAgentInfo = {
      wants: [want],
      actionType: wantAgent.OperationType.START_ABILITY,
      requestCode: requestCode,
      actionFlags: [wantAgent.WantAgentFlags.CONSTANT_FLAG]
    };
    try {
      const agent = await wantAgent.getWantAgent(info);
      this.cachedAgent = agent;
      return agent;
    } catch (_error) {
      return undefined;
    }
  }
}
