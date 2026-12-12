import { common } from '@kit.AbilityKit';
import { SymbolGlyphModifier, uiObserver, window } from '@kit.ArkUI';
import { pasteboard } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HdsTabs, HdsTabsController, hdsMaterial } from '@kit.UIDesignKit';
import {
  AppProxyMode, AppProxyView, ConnectionCounts, DEFAULT_NODE_PROBE_URL,
  DnsStrategy, formatAppProxySummary, isControlEnabled, RoutingMode, SessionPreferences, ThemeMode,
  UiNodesState, UiConnectionsState, UiSessionState, VpnNotificationState
} from '@proxypane/contract';
import { UiProfileState } from '@proxypane/profile-store';
import { DiagnosticExporter } from '../control/DiagnosticExport';
import { applyApplicationColorMode, isMediumOrLarger, ThemeColors, ThemeMotion } from '../theme/ThemeTokens';
import { HomeTab } from '../components/HomeTab';
import { GlobalExitSheet } from '../components/GlobalExitSheet';
import { NodesPresentation, NodesTab } from '../components/NodesTab';
import { HomeTraffic, SessionPresentation } from '../control/SessionPresentation';
import { ProfileCatalog } from '../control/ProfileCatalog';
import { ProfileForms, ProfileSheets } from '../components/ProfileSheets';
import { ProfilesTab } from '../components/ProfilesTab';
import { SettingsTab } from '../components/SettingsTab';
import { LogDestination } from '../components/LogDestination';
import { AboutPage } from '../components/AboutPage';
import { AppProxyPage } from '../components/AppProxyPage';
import { AppCatalogPickerPage } from '../components/AppCatalogPickerPage';
import { ManualBundleSheet } from '../components/ManualBundleSheet';
import { ConnectionsDestination, ConnectionsPresentation } from '../components/ConnectionsDestination';
import { EntryRuntime } from '../control/EntryRuntime';

const STATUS_TAG = 'PPStatus';
PersistentStorage.persistProp('connectionStateFilter', 'active');

/** Mobile-first 4-tab ProxyPane UI (首页 / 节点 / 配置 / 设置) with Navigation subpages.
 * All session state comes from ControlSessionClient; controls stay gated by CoreDescriptor capabilities.
 */
@Entry
@Component
struct Index {
  @Env(SystemProperties.BREAK_POINT) breakpoint: uiObserver.WindowSizeLayoutBreakpointInfo;
  @Env(SystemProperties.WINDOW_AVOID_AREA) avoidArea: window.UIEnvWindowAvoidAreaInfoVP;
  private readonly navPathStack: NavPathStack = new NavPathStack();
  private readonly tabsController: HdsTabsController = new HdsTabsController();
  @State currentTab: number = 0;
  @State private session: SessionPresentation = new SessionPresentation();
  @State private traffic: HomeTraffic = new HomeTraffic();
  @State exportingDiagnostics: boolean = false;
  private readonly diagnosticExporter: DiagnosticExporter = new DiagnosticExporter({
    setBusy: (busy: boolean): void => { this.exportingDiagnostics = busy; },
    notify: (message: string): void => { this.showToast(message); }
  });
  @State private catalog: ProfileCatalog = new ProfileCatalog();
  @State private nodes: NodesPresentation = new NodesPresentation();
  @State nodeProbeUrl: string = DEFAULT_NODE_PROBE_URL;
  @State private appProxy: AppProxyView = { mode: 'profile', bundles: [], applying: false, reconnecting: false };
  @State showManualBundleSheet: boolean = false;
  @State notification: VpnNotificationState = {
    permission: 'unknown', permissionBusy: false, published: false, lastErrorCode: ''
  };
  @State themeMode: ThemeMode = 'system';
  @State showGlobalExitSheet: boolean = false;
  @State private forms: ProfileForms = new ProfileForms();
  @State private connectionCounts: ConnectionCounts | undefined = undefined;
  @State private connections: ConnectionsPresentation = new ConnectionsPresentation();
  private readonly runtime: EntryRuntime = new EntryRuntime({
    notify: (message: string): void => { this.showToast(message); },
    currentTab: (): number => this.currentTab,
    paused: (): boolean => this.connections.paused,
    onConnections: (state: UiConnectionsState): void => {
      this.connections.view = state;
      const previous = this.connectionCounts;
      if (previous?.active !== state.counts?.active || previous?.closed !== state.counts?.closed) {
        this.connectionCounts = state.counts;
      }
    },
    onSession: (state: UiSessionState): void => { this.syncSessionState(state); },
    onProfile: (state: UiProfileState): void => { this.syncProfileState(state); },
    onNodes: (state: UiNodesState): void => { this.nodes.update(state); },
    onOfflineRevision: (ref: string): void => { this.nodes.offlineRef = ref; },
    onEdit: (id: string): void => { this.forms.open('edit', id); },
    onRequestExit: (): void => { this.showGlobalExitSheet = true; },
    confirmDelete: (targetName: string, active: boolean, onConfirm: () => void): void => {
      this.getUIContext().showAlertDialog({
        title: `删除「${targetName}」？`,
        message: active ?
          '删除配置将先断开当前 VPN 连接，且不可撤销。' :
          '删除后该配置及历史备份将从本机移除，且不可撤销。',
        primaryButton: { value: '取消', action: (): void => {} },
        secondaryButton: {
          value: active ? '断开并删除' : '删除',
          fontColor: ThemeColors.statusError,
          action: (): void => { if (!this.runtime.lifecycle.disposed) onConfirm(); }
        }
      });
    },
    onNotification: (state: VpnNotificationState): void => { this.notification = state; },
    onAppProxy: (view: AppProxyView): void => { this.appProxy = view; },
    onPreferences: (loaded: SessionPreferences): void => {
      this.themeMode = loaded.themeMode;
      this.nodeProbeUrl = loaded.nodeProbeUrl;
      this.nodes.layout = loaded.nodeLayout;
      this.nodes.sort = loaded.nodeSortMode;
    }
  });

  private syncSessionState(s: UiSessionState): void {
    if (!this.runtime.sessionCtrl) return;
    this.session.update(s, this.runtime.sessionCtrl);
    this.traffic.update(s);
    this.session.canStart = this.runtime.sessionCtrl.canStartUi(this.catalog.hasSelectedProfile, this.runtime.coreDescriptor.linked);
    if (!this.runtime.appProxyEditor?.isEditing() && (s.appProxyMode !== this.appProxy.mode ||
      s.appProxyBundles.length !== this.appProxy.bundles.length ||
      s.appProxyBundles.some((pkg: string, i: number): boolean => pkg !== this.appProxy.bundles[i]))) {
      this.appProxy = { mode: s.appProxyMode, bundles: s.appProxyBundles.slice(), applying: false, reconnecting: false };
    }
    if (!this.session.online()) {
      this.nodes.initialSync = false;
    }
  }

  private syncProfileState(s: UiProfileState): void {
    this.catalog.update(s);
    this.session.canStart = this.runtime.sessionCtrl?.canStartUi(s.hasSelectedProfile, this.runtime.coreDescriptor.linked) ?? false;
    this.forms.updateErrors(s.addSheetError, s.editSheetError);
  }

  aboutToAppear(): void {
    this.runtime.start(this.getUIContext().getHostContext() as common.UIAbilityContext);
  }

  onPageShow(): void {
    this.runtime.lifecycle.show();
  }

  onPageHide(): void {
    this.runtime.lifecycle.hide();
  }

  aboutToDisappear(): void {
    this.runtime.dispose();
    this.diagnosticExporter.dispose();
  }

  private exportDiagnostics(): void {
    this.diagnosticExporter.run(this.runtime.context, {
      appVersion: this.runtime.self?.versionName || 'unknown',
      core: this.runtime.coreDescriptor,
      status: this.session.displayStatus,
      snapshot: this.session.snapshotView,
      routingMode: this.session.routingMode,
      dnsStrategy: this.session.dnsStrategy,
      notificationPermission: this.notification.permission,
      profileCount: this.catalog.profiles.length,
      hasSelectedProfile: this.catalog.hasSelectedProfile
    }, this.runtime.logs.snapshot);
  }

  private connectionsFeatureEnabled(): boolean {
    return isControlEnabled(this.runtime.coreDescriptor, 'connections');
  }

  private connectionsSettingsSummary(): string {
    if (!this.session.online() || !this.connectionsFeatureEnabled()) {
      return '';
    }
    return this.connectionCounts ? `${this.connectionCounts.active} 条活跃` : '';
  }

  private async copyPlainText(label: string, value: string): Promise<void> {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed === '—') {
      return;
    }
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, trimmed);
      await pasteboard.getSystemPasteboard().setData(data);
      this.showToast(`已复制${label}`);
    } catch (_error) {
      this.showToast(`复制${label}失败`);
    }
  }

  private switchTab(index: number): void {
    this.currentTab = index;
    this.runtime.syncConnections();
    this.tabsController.changeIndex(index);
  }

  private onTabChanged(index: number): void {
    this.currentTab = index;
    this.runtime.syncConnections();
    if (index !== 1) {
      this.runtime.nodesCtrl?.cancelProbe();
    }
    if (index === 1 && this.session.online() && isControlEnabled(this.runtime.coreDescriptor, 'groups')) {
      this.runtime.nodesCtrl?.runLoadGroups();
    }
  }

  private showToast(message: string): void {
    if (this.runtime.lifecycle.disposed || message.length === 0) {
      return;
    }
    try {
      this.getUIContext().getPromptAction().showToast({ message: message, duration: 1800 });
    } catch (_error) {
      // Ignore when UI context is detached.
    }
  }

  private openSubPage(name: string): void {
    if (name === 'app_proxy') {
      if (this.session.busy() || !this.runtime.appProxyEditor?.begin()) return;
    }
    this.navPathStack.pushPath({ name: name });
  }

  private appProxyRowSummary(): string {
    const base = formatAppProxySummary(this.appProxy.mode, this.appProxy.bundles.length);
    return this.appProxy.reconnecting ? `${base} · 切换中` : base;
  }

  private exitAppProxyPage(): void {
    if (this.navPathStack.getAllPathName().indexOf('app_proxy') < 0) {
      this.runtime.appProxyEditor?.exit();
    }
  }

  private applyThemeMode(mode: ThemeMode): void {
    this.themeMode = mode;
    this.runtime.prefs?.updateThemeMode(mode).catch(() => { this.showToast('无法保存主题设置'); });
    if (this.runtime.context === undefined || !applyApplicationColorMode(this.runtime.context, mode)) {
      hilog.warn(0x0000, STATUS_TAG, 'Failed to apply theme mode %{public}s', mode);
      this.showToast('主题切换未能立即生效，将在下次启动时应用');
    }
  }

  private globalExitDelay(): string {
    if (this.session.globalOutbound.length === 0) {
      return '';
    }
    return this.nodes.snapshot.nodeDelayMap[this.session.globalOutbound] ?? '';
  }

  private currentWidthBp(): WidthBreakpoint {
    return this.breakpoint !== undefined ? this.breakpoint.widthBreakpoint : WidthBreakpoint.WIDTH_SM;
  }

  // Only the scrolling surface can extend under the gesture indicator.
  private scrollInset(): number {
    if (isMediumOrLarger(this.currentWidthBp()) || !this.avoidArea || this.avoidArea.keyboard.bottomRect.height > 0) {
      return 0;
    }
    return this.avoidArea.navigationIndicator.bottomRect.height;
  }

  private sheetPreferType(): SheetType {
    return isMediumOrLarger(this.currentWidthBp()) ? SheetType.CENTER : SheetType.BOTTOM;
  }

  private buildBottomTabStyle(label: string, icon: Resource, activeIcon: Resource): BottomTabBarStyle {
    const symbol: TabBarSymbol = {
      normal: new SymbolGlyphModifier(icon)
        .fontSize(22)
        .fontColor([ThemeColors.textMuted]),
      selected: new SymbolGlyphModifier(activeIcon)
        .fontSize(22)
        .fontColor([ThemeColors.accentText])
    };
    return BottomTabBarStyle.of(symbol, label)
      .labelStyle({
        selectedColor: ThemeColors.accentText,
        unselectedColor: ThemeColors.textMuted
      });
  }

  @Builder
  private buildGlobalExitSheet() {
    GlobalExitSheet({
      candidates: this.session.activeRouting?.globalCandidates ?? [],
      selectedTag: this.session.globalOutbound,
      nodeDelayMap: this.nodes.snapshot.nodeDelayMap,
      memberTypeMap: this.nodes.snapshot.memberTypeMap,
      busy: this.session.busy(),
      onPick: (tag: string): void => {
        this.showGlobalExitSheet = false;
        this.runtime.sessionCtrl?.applyPolicyChange(
          this.runtime.buildPolicyWithOverrides('global', this.session.dnsStrategy, tag)
        ).catch(() => { this.showToast('无法应用路由策略'); });
      }
    })
  }

  @Builder
  private buildManualBundleSheet() {
    ManualBundleSheet({
      onSubmit: (draft: string): string => {
        const error = this.runtime.appProxyEditor?.addManual(draft) ?? '无法添加应用';
        if (error.length === 0) this.showManualBundleSheet = false;
        return error;
      }
    })
  }

  @Builder
  private buildNavDestination(name: string) {
    if (name === 'logs' || name === 'process_logs') {
      NavDestination() {
        LogDestination({
          page: name,
          widthBp: this.currentWidthBp(),
          bottomInset: this.scrollInset(),
          connected: this.session.online(),
          ended: this.session.connectionStatus === 'service_ended',
          coreDescriptor: this.runtime.coreDescriptor,
          session: this.runtime.logs,
          exporting: this.exportingDiagnostics,
          notify: (message: string): void => { this.showToast(message); },
          onBack: (): void => { this.navPathStack.pop(); },
          onOpenHistory: (): void => { this.openSubPage('process_logs'); },
          onCopy: (text: string): void => { this.copyPlainText('可见日志', text); },
          onExport: (): void => { this.exportDiagnostics(); }
        })
      }
      .hideTitleBar(true)
      .hideToolBar(true)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP])
      .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], this.scrollInset() > 0 ? [LayoutSafeAreaEdge.BOTTOM] : [])
      .backgroundColor(ThemeColors.bgCanvas)
      .onShown((): void => { if (name === 'logs') this.runtime.lifecycle.setLogsVisible(true); })
      .onHidden((): void => { if (name === 'logs') this.runtime.lifecycle.setLogsVisible(false); })
    } else if (name === 'about') {
      NavDestination() {
        AboutPage({
          widthBp: this.currentWidthBp(),
          versionName: this.runtime.self?.versionName ?? '',
          coreLabel: this.runtime.coreDescriptor.linked ?
            `${this.runtime.coreDescriptor.coreId} ${this.runtime.coreDescriptor.coreVersion}` : ''
        })
      }
      .title('关于')
      .backgroundColor(ThemeColors.bgCanvas)
    } else if (name === 'app_proxy') {
      NavDestination() {
        AppProxyPage({
          widthBp: this.currentWidthBp(),
          bottomInset: this.scrollInset(),
          mode: this.appProxy.mode,
          bundles: this.appProxy.bundles,
          isConnected: this.session.online(),
          busy: this.session.busy(),
          onSelectMode: (m: AppProxyMode): void => {
            this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
              this.runtime.appProxyEditor?.selectMode(m);
            });
          },
          onOpenCatalog: (): void => {
            this.navPathStack.pushPath({ name: 'app_catalog' });
          },
          onOpenManualSheet: (): void => {
            this.showManualBundleSheet = true;
          },
          onRemoveBundle: (pkg: string): void => {
            this.runtime.appProxyEditor?.remove(pkg);
          },
          onClearBundles: (): void => {
            this.runtime.appProxyEditor?.clear();
          }
        })
      }
      .title('分应用代理')
      .backgroundColor(ThemeColors.bgCanvas)
      .onHidden((): void => { this.exitAppProxyPage(); })
      .onDisAppear((): void => { this.exitAppProxyPage(); })
    } else if (name === 'app_catalog') {
      NavDestination() {
        AppCatalogPickerPage({
          widthBp: this.currentWidthBp(),
          bottomInset: this.scrollInset(),
          selectedBundles: this.appProxy.bundles,
          onToggleBundle: (pkg: string): void => {
            this.runtime.appProxyEditor?.toggle([pkg]);
          },
          onToggleFilteredAll: (filtered: string[]): void => {
            this.runtime.appProxyEditor?.toggle(filtered);
          }
        })
      }
      .title('选择常见应用')
      .backgroundColor(ThemeColors.bgCanvas)
    } else if (name === 'connections') {
      NavDestination() {
        ConnectionsDestination({
          widthBp: this.currentWidthBp(),
          connected: this.session.online(),
          featureEnabled: this.connectionsFeatureEnabled(),
          model: this.connections,
          controller: this.runtime.connectionsCtrl,
          currentSession: (): string => this.runtime.connectionSession(),
          onPauseChange: (): void => { this.runtime.syncConnections(); },
          onBack: (): void => { this.navPathStack.pop(); },
          onReturnHome: (): void => {
            this.navPathStack.pop();
            this.switchTab(0);
          },
          notify: (message: string): void => { this.showToast(message); },
          onCopy: (label: string, text: string): void => { this.copyPlainText(label, text); }
        })
      }
      .hideTitleBar(true)
      .backgroundColor(ThemeColors.bgCanvas)
      .onShown((): void => { this.runtime.lifecycle.setConnectionsVisible(true); })
      .onHidden((): void => { this.runtime.lifecycle.setConnectionsVisible(false); })
      .onBackPressed((): boolean => {
        this.runtime.lifecycle.setConnectionsVisible(false);
        return false;
      })
    }
  }

  build() {
    Navigation(this.navPathStack) {
      Column() {
        HdsTabs({ controller: this.tabsController }) {
        TabContent() {
          HomeTab({
            widthBp: this.currentWidthBp(),
            session: this.session,
            traffic: this.traffic,
            catalog: this.catalog,
            core: this.runtime.coreDescriptor,
            policyGroupsCount: this.nodes.visible(this.session.online(), this.session.snapshotView?.profileRef ?? '').length,
            globalExitDelay: this.globalExitDelay(),
            counts: this.connectionCounts,
            appProxy: this.appProxy,
            controller: this.runtime.sessionCtrl,
            onOpenLogs: (): void => {
              this.openSubPage('logs');
            },
            onOpenNodes: (): void => {
              this.switchTab(1);
            },
            onOpenProfiles: (): void => {
              this.switchTab(2);
            },
            onOpenAddProfile: (): void => {
              this.forms.open('add');
            },
            onImportLocal: (): void => {
              this.runtime.profileCtrl?.runImportLocal();
            },
            onOpenSwitchProfile: (): void => {
              this.forms.open('switch');
            },
            onOpenGlobalExit: (): void => {
              this.showGlobalExitSheet = true;
            },
            onSetRoutingMode: (mode: RoutingMode): void => {
              this.runtime.sessionCtrl?.applyPolicyChange(
                this.runtime.buildPolicyWithOverrides(mode, this.session.dnsStrategy, this.session.globalOutbound)
              ).catch(() => { this.showToast('无法应用路由策略'); });
            },
            onOpenConnections: (): void => {
              this.openSubPage('connections');
            },
            onOpenAppProxy: (): void => {
              this.openSubPage('app_proxy');
            }
          })
        }
        .tabBar(this.buildBottomTabStyle('首页', $r('sys.symbol.house'), $r('sys.symbol.house_fill')))

        TabContent() {
          NodesTab({
            widthBp: this.currentWidthBp(),
            profilesCount: this.catalog.profiles.length,
            model: this.nodes,
            isConnected: this.session.online(),
            profileRef: this.session.snapshotView?.profileRef ?? '',
            core: this.runtime.coreDescriptor,
            controller: this.runtime.nodesCtrl,
            prefs: this.runtime.prefs,
            probeUrl: this.nodeProbeUrl,
            onSaveError: (): void => { this.showToast('无法保存节点显示设置'); },
            onOpenAddProfile: (): void => {
              this.forms.open('add');
            },
            onImportLocal: (): void => {
              this.runtime.profileCtrl?.runImportLocal();
            }
          })
        }
        .tabBar(this.buildBottomTabStyle('节点', $r('sys.symbol.worldclock'), $r('sys.symbol.worldclock_fill')))

        TabContent() {
          ProfilesTab({
            widthBp: this.currentWidthBp(),
            catalog: this.catalog,
            runningProfileId: this.session.runningProfileId,
            sessionActive: this.session.active,
            onOpenAddProfile: (): void => {
              this.forms.open('add');
            },
            onImportLocal: (): void => {
              this.runtime.profileCtrl?.runImportLocal();
            },
            onRefreshAll: (): void => {
              this.runtime.profileCtrl?.refreshAll();
            },
            onSelectProfile: (id: string): void => {
              if (id !== this.catalog.selectedProfileId) {
                this.runtime.profileCtrl?.runSelect(id);
              }
            },
            onRefreshProfile: (id: string): void => {
              this.runtime.profileCtrl?.refreshSingle(id);
            },
            onMoreProfile: (id: string): void => {
              this.forms.open('more', id);
            }
          })
        }
        .tabBar(this.buildBottomTabStyle('配置', $r('sys.symbol.doc_text'), $r('sys.symbol.doc_text_fill')))

        TabContent() {
          SettingsTab({
            widthBp: this.currentWidthBp(),
            dnsStrategy: this.session.dnsStrategy,
            appProxySummary: this.appProxyRowSummary(),
            appProxyBusy: this.appProxy.applying ||
              this.session.busy(),
            appProxyReconnecting: this.appProxy.reconnecting,
            nodeProbeUrl: this.nodeProbeUrl,
            themeMode: this.themeMode,
            notification: this.notification,
            notifications: this.runtime.notifications,
            connected: this.session.online(),
            policyBusy: this.session.busy(),
            versionName: this.runtime.self?.versionName ?? '',
            dnsPolicyEnabled: isControlEnabled(this.runtime.coreDescriptor, 'dnsPolicy'),
            probeEnabled: isControlEnabled(this.runtime.coreDescriptor, 'probe'),
            connectionsSummary: this.connectionsSettingsSummary(),
            onDnsChange: (strategy: DnsStrategy): void => {
              this.runtime.sessionCtrl?.applyPolicyChange(
                this.runtime.buildPolicyWithOverrides(this.session.routingMode, strategy, this.session.globalOutbound)
              ).catch(() => { this.showToast('无法应用 DNS 策略'); });
            },
            onProbeUrlChange: (url: string): void => {
              this.nodeProbeUrl = url;
              this.runtime.prefs?.updateNodeProbeUrl(url).catch(() => { this.showToast('无法保存测速地址'); });
            },
            onThemeChange: (mode: ThemeMode): void => { this.applyThemeMode(mode); },
            notify: (message: string): void => { this.showToast(message); },
            onOpenAppProxy: (): void => { this.openSubPage('app_proxy'); },
            onOpenConnections: (): void => { this.openSubPage('connections'); },
            onOpenLogs: (): void => {
              this.openSubPage('logs');
            },
            onOpenAbout: (): void => {
              this.openSubPage('about');
            }
          })
        }
        .tabBar(this.buildBottomTabStyle('设置', $r('sys.symbol.gearshape'), $r('sys.symbol.gearshape_fill')))
      }
      .barPosition(BarPosition.End)
      .vertical(false)
      .barOverlap(true)
      .barMode(BarMode.Fixed)
      .barBackgroundColor(Color.Transparent)
      .animationDuration(220)
      .barFloatingStyle({
        barWidth: { mediumWidth: 350, largeWidth: 392 },
        systemMaterialEffect: {
          materialType: hdsMaterial.MaterialType.IMMERSIVE,
          materialLevel: hdsMaterial.MaterialLevel.ADAPTIVE
        }
      })
      .onSelected((index: number): void => {
        this.currentTab = index;
        this.runtime.syncConnections();
      })
      .onChange((index: number): void => {
        this.onTabChanged(index);
      })
      .layoutWeight(1)
      .width('100%')

      ProfileSheets({
        forms: this.forms,
        preferType: this.sheetPreferType(),
        catalog: this.catalog,
        runningProfileId: this.session.runningProfileId,
        sessionActive: this.session.active,
        controller: this.runtime.profileCtrl,
        onManage: (): void => { this.switchTab(2); }
      })

      Column()
        .height(0)
        .bindSheet($$this.showGlobalExitSheet, this.buildGlobalExitSheet(), {
          title: { title: '选择全局节点' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showManualBundleSheet, this.buildManualBundleSheet(), {
          title: { title: '手动添加包名' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      }
      .height('100%')
      .width('100%')
      .backgroundColor(ThemeColors.bgCanvas)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    }
    .mode(NavigationMode.Stack)
    .hideTitleBar(true)
    .hideToolBar(true)
    .onNavBarStateChange((visible: boolean): void => {
      this.runtime.lifecycle.setRootVisible(visible);
    })
    .navDestination(this.buildNavDestination)
    .width('100%')
    .height('100%')
    .backgroundColor(ThemeColors.bgCanvas)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
