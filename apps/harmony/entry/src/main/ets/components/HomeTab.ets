import {
  ConnectionStatus, formatServiceStateLabel, RoutingMode, ServiceSnapshot
} from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct HomeTab {
  @Prop profiles: ProfileMeta[] = [];
  @Prop selectedProfile: ProfileMeta | undefined = undefined;
  @Prop runningProfile: ProfileMeta | undefined = undefined;
  @Prop effectiveStatus: ConnectionStatus = 'disconnected';
  @Prop snapshotView: ServiceSnapshot | undefined = undefined;
  @Prop coreLinked: boolean = false;
  @Prop routingModesEnabled: boolean = true;
  @Prop connectBusy: boolean = false;
  @Prop stopBusy: boolean = false;
  @Prop switchingPolicy: boolean = false;
  @Prop serviceEndedAbnormal: boolean = false;
  @Prop homeErrorKind: string = '';
  @Prop userErrorText: string = '';
  @Prop profileErrorText: string = '';
  @Prop uptimeText: string = '00:00:00';
  @Prop trafficAvailable: boolean = false;
  @Prop rxRateText: string = '—';
  @Prop rxTotalText: string = '—';
  @Prop txRateText: string = '—';
  @Prop txTotalText: string = '—';
  @Prop routingMode: RoutingMode = 'rule';
  @Prop globalSupported: boolean = false;
  @Prop directSupported: boolean = true;
  @Prop globalOutbound: string = '';
  @Prop globalCandidatesCount: number = 0;
  @Prop activeRuleNodeName: string = '';
  @Prop activeRuleNodeDelay: string = '';
  @Prop globalExitDelay: string = '';
  @Prop canStart: boolean = false;
  @Prop canCancel: boolean = false;
  @Prop canStop: boolean = false;

  onConnect: () => void = (): void => {};
  onDisconnect: () => void = (): void => {};
  onReconnectSelected: () => void = (): void => {};
  onOpenLogs: () => void = (): void => {};
  onOpenNodes: () => void = (): void => {};
  onOpenProfiles: () => void = (): void => {};
  onOpenAddProfile: () => void = (): void => {};
  onImportLocal: () => void = (): void => {};
  onOpenSwitchProfile: () => void = (): void => {};
  onOpenGlobalExit: () => void = (): void => {};
  onSetRoutingMode: (mode: RoutingMode) => void = (): void => {};

  private isSessionConnected(): boolean {
    return this.effectiveStatus === 'connected' &&
      this.snapshotView?.phase === 'session' &&
      this.snapshotView?.session.state === 'Connected';
  }

  private isSessionActive(): boolean {
    return this.effectiveStatus === 'connected' ||
      this.effectiveStatus === 'connecting' ||
      this.effectiveStatus === 'syncing';
  }

  private isTransitionBusy(): boolean {
    return this.connectBusy ||
      this.stopBusy ||
      this.switchingPolicy ||
      this.effectiveStatus === 'connecting' ||
      this.effectiveStatus === 'syncing' ||
      this.snapshotView?.session.state === 'Starting' ||
      this.snapshotView?.session.state === 'Stopping';
  }

  private hasObservableSession(): boolean {
    return this.isSessionConnected() ||
      this.stopBusy ||
      this.canCancel ||
      this.canStop ||
      this.effectiveStatus === 'syncing' ||
      this.effectiveStatus === 'connecting';
  }

  private hasBodyError(): boolean {
    return this.selectedProfile === undefined ||
      this.selectedProfile.current === null ||
      this.selectedProfile.status === 'unreadable';
  }

  private hasUrlWarning(): boolean {
    return this.selectedProfile?.status === 'url_unreadable';
  }

  private displayProfile(): ProfileMeta | undefined {
    if (this.isSessionActive() && this.runningProfile !== undefined) {
      return this.runningProfile;
    }
    return this.selectedProfile ?? this.profiles[0];
  }

  private hasProfileMismatch(): boolean {
    return this.isSessionActive() &&
      this.selectedProfile !== undefined &&
      this.runningProfile !== undefined &&
      this.selectedProfile.id !== this.runningProfile.id;
  }

  private dotColor(): Resource {
    if (this.isSessionConnected()) {
      return ThemeColors.statusOk;
    }
    if (this.stopBusy || this.canCancel || this.effectiveStatus === 'syncing') {
      return ThemeColors.accentText;
    }
    if (this.canStop && !this.canStart) {
      return ThemeColors.statusWarn;
    }
    if (this.hasBodyError() || (this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal)) {
      return ThemeColors.statusError;
    }
    if (this.homeErrorKind === 'auth_denied' || this.homeErrorKind === 'vpn_conflict' || this.hasUrlWarning()) {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.textMuted;
  }

  private heroTitle(): string {
    if (this.isSessionConnected()) {
      return '已连接';
    }
    if (this.stopBusy) {
      return '正在断开…';
    }
    if (this.canCancel) {
      return '正在连接…';
    }
    if (this.effectiveStatus === 'syncing') {
      return '正在恢复状态…';
    }
    if (this.canStop && !this.canStart) {
      return formatServiceStateLabel(this.effectiveStatus, this.snapshotView);
    }
    if (this.hasBodyError()) {
      return '当前配置无法使用';
    }
    if (this.homeErrorKind === 'auth_denied') {
      return '未开启 VPN 权限';
    }
    if (this.homeErrorKind === 'vpn_conflict') {
      return '已有其他 VPN 运行';
    }
    if (this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal) {
      return '连接已中断';
    }
    return '未连接';
  }

  private heroSubtitle(): string {
    if (this.stopBusy) {
      return '正在恢复系统默认网络…';
    }
    if (this.canCancel) {
      return '正在建立连接，首次连接请在系统弹窗中点击允许';
    }
    if (this.effectiveStatus === 'syncing') {
      return '正在同步连接状态，如长时间未恢复可点击停止';
    }
    if (this.canStop && !this.canStart) {
      return this.userErrorText.length > 0 ? this.userErrorText : '当前状态未确认，可点击停止以回收资源';
    }
    if (this.hasBodyError()) {
      return '配置无效或不可读取，请前往配置页检查或更换';
    }
    if (this.homeErrorKind === 'auth_denied') {
      return '系统授权已被拒绝，请重新连接并在弹窗中点击允许';
    }
    if (this.homeErrorKind === 'vpn_conflict') {
      return '请先断开其他应用的 VPN 后再试';
    }
    if (this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal) {
      return '后台运行被系统停止，点击下方按钮可重新连接';
    }
    if (this.selectedProfile !== undefined) {
      return `已选 ${this.selectedProfile.name}`;
    }
    return '请选择一个配置后开始连接';
  }

  private delayColor(label: string): Resource {
    if (label === '超时' || label === '不可用') {
      return ThemeColors.statusError;
    }
    if (label.endsWith('ms')) {
      const val = parseInt(label, 10);
      if (!Number.isNaN(val) && val > 250) {
        return ThemeColors.statusWarn;
      }
      return ThemeColors.statusOk;
    }
    return ThemeColors.textMuted;
  }

  @Builder
  private buildHeroActionButton() {
    if (this.isSessionConnected()) {
      Button('断开连接')
        .id('disconnect-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textPrimary)
        .backgroundColor(ThemeColors.bgSub)
        .enabled(this.canStop)
        .accessibilityText('断开 VPN')
        .onClick((): void => {
          this.onDisconnect();
        })
    } else if (this.stopBusy) {
      Button('正在断开…')
        .id('disconnect-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textMuted)
        .backgroundColor(ThemeColors.bgSub)
        .enabled(false)
    } else if (this.canCancel) {
      Button('取消连接')
        .id('cancel-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textPrimary)
        .backgroundColor(ThemeColors.bgSub)
        .enabled(!this.stopBusy)
        .accessibilityText('取消连接')
        .onClick((): void => {
          this.onDisconnect();
        })
    } else if (this.canStop && !this.canStart) {
      Button('停止连接')
        .id('disconnect-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textPrimary)
        .backgroundColor(ThemeColors.bgSub)
        .enabled(this.canStop)
        .accessibilityText('停止 VPN 连接')
        .onClick((): void => {
          this.onDisconnect();
        })
    } else if (this.hasBodyError()) {
      Button('前往配置查看')
        .id('home-goto-profiles-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.onAccent)
        .backgroundColor(ThemeColors.accentFill)
        .onClick((): void => {
          this.onOpenProfiles();
        })
    } else {
      Button(this.homeErrorKind === 'vpn_conflict' ? '重试连接' :
        (this.homeErrorKind === 'auth_denied' ||
          (this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal)) ? '重新连接' : '连接')
        .id('connect-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.onAccent)
        .backgroundColor(ThemeColors.accentFill)
        .enabled(this.canStart && this.coreLinked)
        .accessibilityText('连接 VPN')
        .onClick((): void => {
          this.onConnect();
        })
    }
  }

  @Builder
  private buildModeSegment(label: string, mode: RoutingMode, idStr: string, disabled: boolean) {
    Button(label)
      .id(idStr)
      .layoutWeight(1)
      .height(ThemeSpacing.touchMinHeight)
      .borderRadius(ThemeRadius.pill)
      .fontSize(ThemeFont.rowValue)
      .fontWeight(this.routingMode === mode ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.routingMode === mode ? ThemeColors.textPrimary : ThemeColors.textSecondary)
      .backgroundColor(this.routingMode === mode ? ThemeColors.bgCard : Color.Transparent)
      .enabled(!disabled)
      .onClick((): void => {
        if (this.routingMode !== mode) {
          this.onSetRoutingMode(mode);
        }
      })
  }

  build() {
    Column() {
      Row() {
        Text('ProxyPane')
          .fontSize(ThemeFont.appTitle)
          .fontWeight(FontWeight.Bold)
          .fontColor(ThemeColors.textPrimary)
      }
      .width('100%')
      .constraintSize({ minHeight: 52 })
      .padding({ left: 18, right: 16, top: 6, bottom: 8 })

      if (this.profiles.length === 0 && !this.hasObservableSession()) {
        Scroll() {
          Column() {
            Column({ space: 10 }) {
              if (this.profileErrorText.length > 0) {
                Text(this.profileErrorText)
                  .id('home-profile-error-banner')
                  .fontSize(ThemeFont.alert)
                  .fontColor(ThemeColors.statusError)
                  .backgroundColor(ThemeColors.alertRedBg)
                  .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                  .borderRadius(ThemeRadius.card)
                  .width('100%')
              }

              Column() {
                SymbolGlyph($r('sys.symbol.checkmark_shield_fill'))
                  .fontSize(28)
                  .fontColor([ThemeColors.accentText])
              }
              .width(56)
              .height(56)
              .borderRadius(ThemeRadius.mark)
              .backgroundColor(ThemeColors.tileSelectedBg)
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Center)
              .margin({ bottom: 6 })

              Text('尚未添加配置')
                .fontSize(ThemeFont.emptyTitle)
                .fontWeight(FontWeight.Bold)
                .fontColor(ThemeColors.textPrimary)

              Text('添加 sing-box JSON 订阅链接或导入本地文件后即可连接。本应用不内置节点，配置仅加密保存在本机。')
                .fontSize(ThemeFont.body)
                .fontColor(ThemeColors.textSecondary)
                .textAlign(TextAlign.Center)
                .lineHeight(21)
                .constraintSize({ maxWidth: 280 })
                .margin({ bottom: 10 })

              Button('添加订阅链接')
                .id('home-add-sub-btn')
                .width('100%')
                .height(ThemeSpacing.touchMinHeight)
                .borderRadius(ThemeRadius.pill)
                .fontSize(ThemeFont.button)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.onAccent)
                .backgroundColor(ThemeColors.accentFill)
                .onClick((): void => {
                  this.onOpenAddProfile();
                })

              Button('从本地文件导入 (.json)')
                .id('home-import-local-btn')
                .width('100%')
                .height(ThemeSpacing.touchMinHeight)
                .borderRadius(ThemeRadius.pill)
                .fontSize(ThemeFont.button)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.accentText)
                .backgroundColor(ThemeColors.bgSub)
                .onClick((): void => {
                  this.onImportLocal();
                })
            }
            .width('100%')
            .padding({ top: 32, bottom: 24, left: 20, right: 20 })
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.card)
            .alignItems(HorizontalAlign.Center)
          }
          .width('100%')
          .constraintSize({ minHeight: '100%' })
          .padding({ left: 16, right: 16, top: 4, bottom: 76 })
          .justifyContent(FlexAlign.Center)
        }
        .layoutWeight(1)
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
      } else {
        Scroll() {
          Column({ space: ThemeSpacing.cardGap }) {
            if (this.hasProfileMismatch()) {
              Row({ space: 10 }) {
                Text(`已选择「${this.selectedProfile?.name ?? ''}」，重连后生效`)
                  .fontSize(ThemeFont.alert)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.statusWarn)
                  .layoutWeight(1)
                Button('立即重连')
                  .id('home-reconnect-btn')
                  .height(34)
                  .padding({ left: 12, right: 12 })
                  .borderRadius(ThemeRadius.pill)
                  .fontSize(12.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.statusWarn)
                  .backgroundColor(ThemeColors.bgCard)
                  .enabled(!this.isTransitionBusy())
                  .onClick((): void => {
                    this.onReconnectSelected();
                  })
              }
              .width('100%')
              .padding({ left: 16, right: 12, top: 8, bottom: 8 })
              .backgroundColor(ThemeColors.alertAmberBg)
              .borderRadius(ThemeRadius.card)
              .alignItems(VerticalAlign.Center)
            } else if (this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal) {
              Row({ space: 10 }) {
                Text('后台连接已被系统停止')
                  .fontSize(ThemeFont.alert)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.statusError)
                  .layoutWeight(1)
                Button('查看日志')
                  .id('home-view-logs-btn')
                  .height(34)
                  .padding({ left: 12, right: 12 })
                  .borderRadius(ThemeRadius.pill)
                  .fontSize(12.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.statusError)
                  .backgroundColor(ThemeColors.bgCard)
                  .onClick((): void => {
                    this.onOpenLogs();
                  })
              }
              .width('100%')
              .padding({ left: 16, right: 12, top: 8, bottom: 8 })
              .backgroundColor(ThemeColors.alertRedBg)
              .borderRadius(ThemeRadius.card)
              .alignItems(VerticalAlign.Center)
            } else if (this.userErrorText.length > 0 && this.homeErrorKind.length === 0 && !this.hasBodyError()) {
              Text(this.userErrorText)
                .id('error-banner')
                .fontSize(ThemeFont.alert)
                .fontColor(ThemeColors.statusError)
                .backgroundColor(ThemeColors.alertRedBg)
                .padding({ left: 16, right: 16, top: 12, bottom: 12 })
                .borderRadius(ThemeRadius.card)
                .width('100%')
            }

            if (this.hasUrlWarning() && !this.hasBodyError()) {
              Row({ space: 10 }) {
                Text('订阅链接无法解密，当前仍可使用已保存的配置连接；请前往配置页修复链接')
                  .id('home-url-warning-banner')
                  .fontSize(ThemeFont.alert)
                  .fontColor(ThemeColors.statusWarn)
                  .layoutWeight(1)
                Button('前往配置')
                  .id('home-url-warning-btn')
                  .height(34)
                  .padding({ left: 12, right: 12 })
                  .borderRadius(ThemeRadius.pill)
                  .fontSize(12.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.statusWarn)
                  .backgroundColor(ThemeColors.bgCard)
                  .onClick((): void => {
                    this.onOpenProfiles();
                  })
              }
              .width('100%')
              .padding({ left: 16, right: 12, top: 8, bottom: 8 })
              .backgroundColor(ThemeColors.alertAmberBg)
              .borderRadius(ThemeRadius.card)
              .alignItems(VerticalAlign.Center)
            }

            Column() {
              Column({ space: 16 }) {
                Column({ space: 5 }) {
                  Row({ space: 9 }) {
                    Circle({ width: 9, height: 9 })
                      .fill(this.dotColor())
                    Text(this.heroTitle())
                      .fontSize(ThemeFont.heroTitle)
                      .fontWeight(FontWeight.Bold)
                      .fontColor(ThemeColors.textPrimary)
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center)

                  if (this.isSessionConnected()) {
                    Row({ space: 4 }) {
                      Text('已持续连接')
                        .fontSize(ThemeFont.body)
                        .fontColor(ThemeColors.textSecondary)
                      Text(this.uptimeText)
                        .id('uptime-text')
                        .fontSize(ThemeFont.body)
                        .fontColor(ThemeColors.textSecondary)
                        .fontFeature("'tnum' 1")
                    }
                    .width('100%')
                  } else {
                    Text(this.heroSubtitle())
                      .fontSize(ThemeFont.body)
                      .fontColor(ThemeColors.textSecondary)
                      .width('100%')
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)

                this.buildHeroActionButton()
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 18, bottom: 16 })

              if (this.isSessionConnected()) {
                Divider()
                  .strokeWidth('1px')
                  .color(ThemeColors.divider)

                Row() {
                  Column({ space: 3 }) {
                    Text('下行')
                      .fontSize(ThemeFont.caption)
                      .fontColor(ThemeColors.textMuted)
                    Text(this.trafficAvailable ? this.rxRateText : '—')
                      .fontSize(ThemeFont.trafficRate)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(ThemeColors.textPrimary)
                      .fontFeature("'tnum' 1")
                    Text(`本次 ${this.trafficAvailable ? this.rxTotalText : '—'}`)
                      .fontSize(ThemeFont.caption)
                      .fontColor(ThemeColors.textSecondary)
                      .fontFeature("'tnum' 1")
                  }
                  .layoutWeight(1)
                  .padding({ right: 16 })
                  .alignItems(HorizontalAlign.Start)

                  Column()
                    .width('1px')
                    .height(44)
                    .backgroundColor(ThemeColors.divider)

                  Column({ space: 3 }) {
                    Text('上行')
                      .fontSize(ThemeFont.caption)
                      .fontColor(ThemeColors.textMuted)
                    Text(this.trafficAvailable ? this.txRateText : '—')
                      .fontSize(ThemeFont.trafficRate)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(ThemeColors.textPrimary)
                      .fontFeature("'tnum' 1")
                    Text(`本次 ${this.trafficAvailable ? this.txTotalText : '—'}`)
                      .fontSize(ThemeFont.caption)
                      .fontColor(ThemeColors.textSecondary)
                      .fontFeature("'tnum' 1")
                  }
                  .layoutWeight(1)
                  .padding({ left: 16 })
                  .alignItems(HorizontalAlign.Start)
                }
                .width('100%')
                .padding({ left: 16, right: 16, top: 12, bottom: 14 })
                .alignItems(VerticalAlign.Center)
              }
            }
            .width('100%')
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.card)

            if (this.profiles.length === 0) {
              Column({ space: 8 }) {
                Text(this.profileErrorText.length > 0 ? this.profileErrorText : '当前没有可用配置，可先断开连接后前往配置页添加或重新导入')
                  .id('home-empty-session-notice')
                  .fontSize(ThemeFont.alert)
                  .fontColor(ThemeColors.statusWarn)
                  .width('100%')
                Button('前往配置页')
                  .id('home-empty-goto-profiles-btn')
                  .height(36)
                  .padding({ left: 14, right: 14 })
                  .borderRadius(ThemeRadius.pill)
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.accentText)
                  .backgroundColor(ThemeColors.bgSub)
                  .onClick((): void => {
                    this.onOpenProfiles();
                  })
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 14 })
              .backgroundColor(ThemeColors.alertAmberBg)
              .borderRadius(ThemeRadius.card)
              .alignItems(HorizontalAlign.Start)
            }

            if (this.displayProfile() !== undefined && this.routingModesEnabled) {
              Column() {
                Column() {
                  Row({ space: 2 }) {
                    this.buildModeSegment('规则', 'rule', 'mode-rule-btn', this.isTransitionBusy())
                    this.buildModeSegment('全局', 'global', 'mode-global-btn',
                      this.isTransitionBusy() || !this.globalSupported)
                    this.buildModeSegment('直连', 'direct', 'mode-direct-btn',
                      this.isTransitionBusy() || !this.directSupported)
                  }
                  .width('100%')
                  .padding(3)
                  .backgroundColor(ThemeColors.bgSub)
                  .borderRadius(ThemeRadius.pill)
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 })

                if (!this.globalSupported) {
                  Text('当前配置无明确代理出站，不支持全局模式')
                    .id('global-unsupported-hint')
                    .fontSize(ThemeFont.caption)
                    .fontColor(ThemeColors.statusWarn)
                    .padding({ left: 16, right: 16, bottom: 10 })
                    .width('100%')
                }
                if (!this.directSupported) {
                  Text('当前配置不支持直连模式')
                    .id('direct-unsupported-hint')
                    .fontSize(ThemeFont.caption)
                    .fontColor(ThemeColors.statusWarn)
                    .padding({ left: 16, right: 16, bottom: 10 })
                    .width('100%')
                }

                Divider()
                  .strokeWidth('1px')
                  .color(ThemeColors.divider)

                if (this.routingMode === 'rule') {
                  if (this.activeRuleNodeName.length > 0) {
                    Row({ space: 6 }) {
                      Text('当前节点')
                        .fontSize(ThemeFont.rowLabel)
                        .fontColor(ThemeColors.textPrimary)
                      Blank()
                      Text(this.activeRuleNodeName)
                        .fontSize(ThemeFont.rowValue)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(ThemeColors.textPrimary)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .constraintSize({ maxWidth: '52%' })
                      if (this.activeRuleNodeDelay.length > 0) {
                        Text(this.activeRuleNodeDelay)
                          .fontSize(ThemeFont.rowValue)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.delayColor(this.activeRuleNodeDelay))
                          .fontFeature("'tnum' 1")
                      }
                      SymbolGlyph($r('sys.symbol.chevron_right'))
                        .fontSize(14)
                        .fontColor([ThemeColors.textMuted])
                    }
                    .id('home-current-node-row')
                    .width('100%')
                    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
                    .padding({ left: 16, right: 14, top: 10, bottom: 10 })
                    .enabled(!this.isTransitionBusy())
                    .onClick((): void => {
                      this.onOpenNodes();
                    })
                  } else {
                    Text('当前配置未定义策略组，将按默认出口路由')
                      .fontSize(ThemeFont.alert)
                      .fontColor(ThemeColors.textSecondary)
                      .width('100%')
                      .constraintSize({ minHeight: 50 })
                      .padding({ left: 16, right: 16, top: 12, bottom: 12 })
                  }
                } else if (this.routingMode === 'global') {
                  if (this.globalSupported && this.globalCandidatesCount > 0) {
                    Row({ space: 6 }) {
                      Text('全局节点')
                        .fontSize(ThemeFont.rowLabel)
                        .fontColor(ThemeColors.textPrimary)
                      Blank()
                      Text(this.globalOutbound.length > 0 ? this.globalOutbound : '请选择全局节点')
                        .fontSize(ThemeFont.rowValue)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(ThemeColors.accentText)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .constraintSize({ maxWidth: '52%' })
                      if (this.globalExitDelay.length > 0) {
                        Text(this.globalExitDelay)
                          .fontSize(ThemeFont.rowValue)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.delayColor(this.globalExitDelay))
                          .fontFeature("'tnum' 1")
                      }
                      SymbolGlyph($r('sys.symbol.chevron_right'))
                        .fontSize(14)
                        .fontColor([ThemeColors.textMuted])
                    }
                    .id('home-global-exit-row')
                    .width('100%')
                    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
                    .padding({ left: 16, right: 14, top: 10, bottom: 10 })
                    .enabled(!this.isTransitionBusy())
                    .onClick((): void => {
                      this.onOpenGlobalExit();
                    })
                  } else {
                    Text('当前配置未包含可用的全局代理节点')
                      .fontSize(ThemeFont.alert)
                      .fontColor(ThemeColors.textSecondary)
                      .width('100%')
                      .constraintSize({ minHeight: 50 })
                      .padding({ left: 16, right: 16, top: 12, bottom: 12 })
                  }
                } else {
                  Text('所有网络请求直接连接，不经过代理节点；断开后恢复系统默认网络')
                    .fontSize(ThemeFont.alert)
                    .fontColor(ThemeColors.textSecondary)
                    .width('100%')
                    .constraintSize({ minHeight: 50 })
                    .padding({ left: 16, right: 16, top: 12, bottom: 12 })
                }
              }
              .width('100%')
              .backgroundColor(ThemeColors.bgCard)
              .borderRadius(ThemeRadius.card)
            }

            if (this.displayProfile() !== undefined) {
              Row({ space: 6 }) {
                Text('当前配置')
                  .fontSize(ThemeFont.rowLabel)
                  .fontColor(ThemeColors.textPrimary)
                Blank()
                Text(this.displayProfile()?.name ?? '')
                  .fontSize(ThemeFont.rowValue)
                  .fontColor(ThemeColors.textSecondary)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .constraintSize({ maxWidth: '60%' })
                SymbolGlyph($r('sys.symbol.chevron_right'))
                  .fontSize(14)
                  .fontColor([ThemeColors.textMuted])
              }
              .id('home-profile-row')
              .width('100%')
              .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
              .padding({ left: 16, right: 14, top: 10, bottom: 10 })
              .backgroundColor(ThemeColors.bgCard)
              .borderRadius(ThemeRadius.card)
              .enabled(!this.isTransitionBusy())
              .onClick((): void => {
                this.onOpenSwitchProfile();
              })
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: 76 })
        }
        .layoutWeight(1)
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
      }
    }
    .width('100%')
    .height('100%')
  }
}
