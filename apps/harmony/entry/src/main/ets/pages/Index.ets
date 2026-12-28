import { copySubscriptionUrl } from '../control/SubscriptionPaste';
import { skipSheetSpringBack } from '../control/SheetDismiss';
import { readLanguage, writeLanguage } from '../control/DisplayPreferences';
import { tr, LanguagePreference } from '@proxypane/contract';
import { applyLanguage, SettingsDraft } from '../control/Language';
import { common } from '@kit.AbilityKit';
import { SymbolGlyphModifier, uiObserver, window } from '@kit.ArkUI';
import { pasteboard } from '@kit.BasicServicesKit';
import { HdsTabs, HdsTabsController, hdsMaterial } from '@kit.UIDesignKit';
import {
  appProxyCount, AppProxyCount, AppProxyView, ConnectionCounts, DnsStrategy, isControlEnabled,
  MAX_APP_BUNDLES, MAX_ONLY_OTHER_APPS, RoutingMode, SessionPreferences,
  UiNodesState, UiConnectionsState, UiSessionState, VpnNotificationState
} from '@proxypane/contract';
import { UiProfileState } from '@proxypane/profile-store';
import { DiagnosticExporter } from '../control/DiagnosticExport';
import { isMediumOrLarger, ThemeColors } from '../theme/ThemeTokens';
import { HomeTab } from '../components/HomeTab';
import { GlobalExitSheet } from '../components/GlobalExitSheet';
import { NodeDisplay, NodesPresentation, NodesTab } from '../components/NodesTab';
import { HomeTraffic, SessionPresentation } from '../control/SessionPresentation';
import { ProfileSnapshot } from '../control/ProfileCatalog';
import { ProfileForms, ProfileSheets } from '../components/ProfileSheets';
import { ProfilesTab } from '../components/ProfilesTab';
import { SettingsPresentation } from '../control/SettingsPresentation';
import { SettingsTab } from '../components/SettingsTab';
import { LogDestination } from '../components/LogDestination';
import { AboutPage } from '../components/AboutPage';
import { AppProxyPage } from '../components/AppProxyPage';
import { AppCatalogPickerPage } from '../components/AppCatalogPickerPage';
import { ConnectionsDestination, ConnectionsPresentation } from '../components/ConnectionsDestination';
import { EntryRuntime } from '../control/EntryRuntime';

/** Mobile-first 4-tab ProxyPane UI (首页 / 节点 / 配置 / 设置) with Navigation subpages.
 * All session state comes from ControlSessionClient; controls stay gated by CoreDescriptor capabilities.
 */
@Entry
@ComponentV2
struct Index {
  @Env(SystemProperties.BREAK_POINT) breakpoint: uiObserver.WindowSizeLayoutBreakpointInfo;
  @Env(SystemProperties.WINDOW_AVOID_AREA) avoidArea: window.UIEnvWindowAvoidAreaInfoVP;
  private readonly navPathStack: NavPathStack = new NavPathStack();
  private readonly tabsController: HdsTabsController = new HdsTabsController();
  @Local currentTab: number = 0;
  private readonly session: SessionPresentation = new SessionPresentation();
  private readonly traffic: HomeTraffic = new HomeTraffic();
  @Local exportingDiagnostics: boolean = false;
  private readonly diagnosticExporter: DiagnosticExporter = new DiagnosticExporter({
    setBusy: (busy: boolean): void => { this.exportingDiagnostics = busy; },
    notify: (message: string): void => { this.showToast(message); }
  });
  @Local private catalog: ProfileSnapshot = new ProfileSnapshot();
  private readonly nodeDisplay: NodeDisplay = new NodeDisplay();
  private readonly nodes: NodesPresentation = new NodesPresentation();
  private readonly settings: SettingsPresentation = new SettingsPresentation();
  @Local private appProxy: AppProxyView = { mode: 'profile', bundles: [], applying: false, reconnecting: false };
  @Local showGlobalExitSheet: boolean = false;
  private readonly forms: ProfileForms = new ProfileForms();
  @Local private connectionCounts: ConnectionCounts | undefined = undefined;
  private readonly connections: ConnectionsPresentation = new ConnectionsPresentation();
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
        title: tr('delete_profile_prompt', [String(targetName)]),
        message: active ?
          tr('confirm_delete_active_profile') :
          tr('confirm_delete_profile'),
        primaryButton: { value: tr('cancel'), action: (): void => {} },
        secondaryButton: {
          value: active ? tr('disconnect_and_delete') : tr('delete'),
          fontColor: ThemeColors.statusError,
          action: (): void => { if (!this.runtime.lifecycle.disposed) onConfirm(); }
        }
      });
    },
    onNotification: (state: VpnNotificationState): void => { this.settings.notification = state; },
    onAppProxy: (view: AppProxyView): void => { this.appProxy = view; },
    onPreferences: (loaded: SessionPreferences): void => {
      this.settings.themeMode = loaded.themeMode;
      this.settings.nodeProbeUrl = loaded.nodeProbeUrl;
      this.nodeDisplay.layout = loaded.nodeLayout;
      this.nodeDisplay.sort = loaded.nodeSortMode;
    }
  });

  private syncSessionState(s: UiSessionState): void {
    if (!this.runtime.sessionCtrl) return;
    this.session.update(s, this.runtime.sessionCtrl);
    this.traffic.update(s);
    this.session.canStart = this.runtime.sessionCtrl.showStartEnabled(this.catalog.hasSelectedProfile, this.runtime.coreDescriptor.linked);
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
    this.catalog = new ProfileSnapshot(s);
    this.session.canStart = this.runtime.sessionCtrl?.showStartEnabled(s.hasSelectedProfile, this.runtime.coreDescriptor.linked) ?? false;
  }

  @Local private language: string = '';
  @Local private fontScale: number = 1;
  @Local private preference: LanguagePreference = readLanguage();

  private readonly activeDrafts: Set<SettingsDraft> = new Set<SettingsDraft>();
  private languagePending: boolean = false;

  private readonly resumeLanguage = (): void => {
    if (this.languagePending) this.updateLanguage();
  };

  private readonly onEditingChange = (draft: SettingsDraft, editing: boolean): void => {
    if (editing) this.activeDrafts.add(draft);
    else this.activeDrafts.delete(draft);
    if (!editing) this.resumeLanguage();
  };

  private readonly updateLanguage = (): void => {
    if (this.runtime.lifecycle.disposed) return;
    // Rebuilding the language-keyed subtree would discard drafts held by the sheets.
    if (this.activeDrafts.size > 0 || this.forms.sheet.kind !== 'none') {
      this.languagePending = true;
      return;
    }
    this.refreshLanguage();
  };

  private refreshLanguage(): void {
    this.languagePending = false;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.fontScale = context.config.fontSizeScale ?? 1;
    const next = applyLanguage(context, this.preference);
    if (next !== this.language) {
      this.language = next;
      this.runtime.refreshLanguage();
    }
  }

  aboutToAppear(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.fontScale = context.config.fontSizeScale ?? 1;
    this.language = applyLanguage(context, this.preference);
    context.eventHub.on('pp:configuration', this.updateLanguage);
    context.eventHub.on('pp:foreground', this.updateLanguage);
    this.runtime.start(context);
  }

  onPageShow(): void {
    this.runtime.lifecycle.show();
  }

  onPageHide(): void {
    this.runtime.lifecycle.hide();
  }

  aboutToDisappear(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    context.eventHub.off('pp:configuration', this.updateLanguage);
    context.eventHub.off('pp:foreground', this.updateLanguage);
    this.runtime.dispose();
    this.diagnosticExporter.dispose();
  }

  private exportDiagnostics(): void {
    this.diagnosticExporter.run(this.runtime.context, {
      appVersion: this.runtime.self?.versionName || 'unknown',
      versionCode: this.runtime.self?.versionCode,
      core: this.runtime.coreDescriptor,
      status: this.session.displayStatus,
      snapshot: this.session.snapshotView,
      routingMode: this.session.routingMode,
      dnsStrategy: this.session.dnsStrategy,
      notificationPermission: this.settings.notification.permission,
      profileCount: this.catalog.profiles.length,
      hasSelectedProfile: this.catalog.hasSelectedProfile
    }, () => this.runtime.logs.reader.exportSnapshot());
  }

  private connectionsFeatureEnabled(): boolean {
    return isControlEnabled(this.runtime.coreDescriptor, 'connections');
  }

  private connectionsSettingsSummary(): string {
    if (!this.session.online() || !this.connectionsFeatureEnabled()) {
      return '';
    }
    return this.connectionCounts ? tr('active_count', [String(this.connectionCounts.active)]) : '';
  }

  private async copyPlainText(label: string, value: string): Promise<void> {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed === '—') {
      return;
    }
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, trimmed);
      await pasteboard.getSystemPasteboard().setData(data);
      this.showToast(tr('copied_item', [String(label)]));
    } catch (_error) {
      this.showToast(tr('copy_failed', [String(label)]));
    }
  }

  private selectTab(index: number): void {
    this.currentTab = index;
    this.runtime.syncConnections();
  }

  private switchTab(index: number): void {
    this.selectTab(index);
    this.tabsController.changeIndex(index);
  }

  private onTabChanged(index: number): void {
    this.selectTab(index);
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

  private rootActive(): boolean {
    return this.runtime.lifecycle.foreground && this.navPathStack.size() === 0;
  }

  private openSubPage(name: string): void {
    if (name === 'app_proxy') {
      if (this.session.busy()) {
        this.showToast(tr('policy_update_pending'));
        return;
      }
      if (!this.runtime.appProxyEditor?.begin()) return;
    }
    this.navPathStack.pushPath({ name: name });
  }

  @Computed
  get appListCount(): AppProxyCount {
    return appProxyCount(this.appProxy.mode, this.appProxy.bundles, this.runtime.self?.bundleName ?? '');
  }

  private exitAppProxyPage(): void {
    if (this.navPathStack.getAllPathName().indexOf('app_proxy') < 0) {
      this.runtime.appProxyEditor?.exit();
    }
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
      nodeLatencyMap: this.nodes.snapshot.nodeLatencyMap,
      memberTypeMap: this.nodes.snapshot.memberTypeMap,
      busy: this.session.busy(),
      onPick: (tag: string): void => {
        this.showGlobalExitSheet = false;
        this.runtime.sessionCtrl?.selectGlobalOutbound(tag).catch(() => { this.showToast(tr('outbound_switch_failed')); });
      }
    })
  }

  @Builder
  private buildNavDestination(name: string) {
    if (name === 'logs' || name === 'process_logs') {
      NavDestination() {
        LogDestination({
          fontScale: this.fontScale,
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
          onCopy: (text: string): void => { this.copyPlainText(tr('visible_logs'), text); },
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
          onBack: (): void => { this.navPathStack.pop(); },
          widthBp: this.currentWidthBp(),
          versionName: this.runtime.self?.versionName ?? '',
          coreLabel: this.runtime.coreDescriptor.linked ?
            `${this.runtime.coreDescriptor.coreId} ${this.runtime.coreDescriptor.coreVersion}` : ''
        })
      }
      .hideTitleBar(true)
      .backgroundColor(ThemeColors.bgCanvas)
    } else if (name === 'app_proxy') {
      NavDestination() {
        AppProxyPage({
          isCurrent: (): boolean => {
            const paths = this.navPathStack.getAllPathName();
            return this.runtime.lifecycle.foreground && paths[paths.length - 1] === 'app_proxy';
          },
          onBack: (): void => { this.navPathStack.pop(); },
          onEditingChange: this.onEditingChange,
          widthBp: this.currentWidthBp(),
          bottomInset: this.scrollInset(),
          fontScale: this.fontScale,
          mode: this.appProxy.mode,
          bundles: this.appProxy.bundles,
          bundleCount: this.appListCount,
          profileApps: this.session.activeRouting?.profileApps,
          catalog: this.catalog,
          isConnected: this.session.online(),
          busy: this.session.busy(),
          editor: this.runtime.appProxyEditor,
          onOpenCatalog: (): void => { this.openSubPage('app_catalog'); }
        })
      }
      .hideTitleBar(true)
      .backgroundColor(ThemeColors.bgCanvas)
      .onHidden((): void => { this.exitAppProxyPage(); })
      .onDisAppear((): void => { this.exitAppProxyPage(); })
    } else if (name === 'app_catalog') {
      NavDestination() {
        AppCatalogPickerPage({
          onBack: (): void => { this.navPathStack.pop(); },
          widthBp: this.currentWidthBp(),
          bottomInset: this.scrollInset(),
          fontScale: this.fontScale,
          selectedBundles: this.appProxy.bundles,
          selfBundle: this.runtime.self?.bundleName ?? '',
          bundleCount: this.appListCount,
          maxBundles: this.appProxy.mode === 'only' ? MAX_ONLY_OTHER_APPS : MAX_APP_BUNDLES,
          onToggleBundle: (pkg: string): void => { this.runtime.appProxyEditor?.toggle([pkg]); },
          onToggleFilteredAll: (filtered: string[]): void => { this.runtime.appProxyEditor?.toggle(filtered); }
        })
      }
      .hideTitleBar(true)
      .backgroundColor(ThemeColors.bgCanvas)
    } else if (name === 'connections') {
      NavDestination() {
        ConnectionsDestination({
          isCurrent: (): boolean => this.runtime.lifecycle.connectionView(this.currentTab, false) === 'list',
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
    Stack() {
      // Recreate translated controls while keeping the runtime and navigation state on Index.
      ForEach([this.language], (language: string): void => {
        this.content()
      }, (language: string): string => language)
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  private content() {
    Navigation(this.navPathStack) {
      Column() {
        HdsTabs({ controller: this.tabsController, index: this.currentTab }) {
          TabContent() {
            HomeTab({
              notify: (message: string): void => { this.showToast(message); },
              widthBp: this.currentWidthBp(),
              fontScale: this.fontScale,
              session: this.session,
              traffic: this.traffic,
              catalog: this.catalog,
              core: this.runtime.coreDescriptor,
              policyGroupsCount: this.nodes.groupCount(this.session.online(),
                this.session.online() ? this.session.snapshotView?.profileRef ?? '' : this.catalog.selectedRef),
              globalExitDelay: this.nodes.snapshot.nodeLatencyMap[this.session.globalOutbound],
              counts: this.connectionCounts,
              appProxy: this.appProxy,
              bundleCount: this.appListCount,
              controller: this.runtime.sessionCtrl,
              onOpenNodes: (): void => { this.switchTab(1); },
              onOpenProfiles: (): void => { this.switchTab(2); },
              onOpenAddProfile: (): void => { this.forms.open('add'); },
              onImportLocal: (): void => { this.runtime.profileCtrl?.runImportLocal(); },
              onOpenSwitchProfile: (): void => { this.forms.open('switch'); },
              onOpenGlobalExit: (): void => { this.showGlobalExitSheet = true; },
              onSetRoutingMode: (mode: RoutingMode): void => {
                this.runtime.sessionCtrl?.changeRoutingMode(mode).catch(() => { this.showToast(tr('could_not_apply_routing_policy')); });
              },
              onOpenConnections: (): void => { this.openSubPage('connections'); },
              onOpenAppProxy: (): void => { this.openSubPage('app_proxy'); }
            })
          }
          .tabBar(this.buildBottomTabStyle(tr('home'), $r('sys.symbol.house'), $r('sys.symbol.house_fill')))

          TabContent() {
            NodesTab({
              widthBp: this.currentWidthBp(),
              fontScale: this.fontScale,
              profilesCount: this.catalog.profiles.length,
              profileError: this.catalog.error,
              hasSelectedProfile: this.catalog.hasSelectedProfile,
              profileUnavailable: this.catalog.profileUnavailable,
              onOpenProfiles: (): void => { this.switchTab(2); },
              snapshot: this.nodes.snapshot,
              groups: this.nodes.visible(this.session.online(), this.session.snapshotView?.profileRef ?? ''),
              display: this.nodeDisplay,
              isConnected: this.session.online(),
              core: this.runtime.coreDescriptor,
              controller: this.runtime.nodesCtrl,
              prefs: this.runtime.prefs,
              settings: this.settings,
              onSaveError: (): void => {
                if (this.currentTab === 1 && this.rootActive()) this.showToast(tr('could_not_save_node_display_settings'));
              },
              onOpenAddProfile: (): void => { this.forms.open('add'); },
              onImportLocal: (): void => { this.runtime.profileCtrl?.runImportLocal(); }
            })
          }
          .tabBar(this.buildBottomTabStyle(tr('nodes'), $r('sys.symbol.worldclock'), $r('sys.symbol.worldclock_fill')))

          TabContent() {
            ProfilesTab({
              session: this.session,
              widthBp: this.currentWidthBp(),
              catalog: this.catalog,
              forms: this.forms,
              controller: this.runtime.profileCtrl
            })
          }
          .tabBar(this.buildBottomTabStyle(tr('profiles'), $r('sys.symbol.doc_text'), $r('sys.symbol.doc_text_fill')))

          TabContent() {
            SettingsTab({
              isCurrent: (): boolean => this.currentTab === 3 && this.rootActive(),
              onEditingChange: this.onEditingChange,
              preference: this.preference,
              onLanguage: (value: LanguagePreference): void => {
                if (!writeLanguage(value)) {
                  this.showToast(tr('could_not_save_language'));
                  return;
                }
                this.preference = value;
                this.updateLanguage();
              },
              widthBp: this.currentWidthBp(),
              dnsStrategy: this.session.dnsStrategy,
              isConnected: this.session.online(),
              busy: this.session.busy(),
              settings: this.settings,
              core: this.runtime.coreDescriptor,
              appProxyMode: this.appProxy.mode,
              bundleCount: this.appListCount,
              applying: this.appProxy.applying || this.session.showBusy(),
              reconnecting: this.appProxy.reconnecting,
              prefs: this.runtime.prefs,
              notifications: this.runtime.notifications,
              versionName: this.runtime.self?.versionName ?? '',
              connectionsSummary: this.connectionsSettingsSummary(),
              onDnsChange: (strategy: DnsStrategy): void => {
                this.runtime.sessionCtrl?.changeDnsStrategy(strategy).catch(() => { this.showToast(tr('could_not_apply_dns_policy')); });
              },
              notify: (message: string): void => { this.showToast(message); },
              onOpenAppProxy: (): void => { this.openSubPage('app_proxy'); },
              onOpenConnections: (): void => { this.openSubPage('connections'); },
              onOpenLogs: (): void => { this.openSubPage('logs'); },
              onOpenAbout: (): void => { this.openSubPage('about'); }
            })
          }
          .tabBar(this.buildBottomTabStyle(tr('settings'), $r('sys.symbol.gearshape'), $r('sys.symbol.gearshape_fill')))
        }
        .barPosition(BarPosition.End)
        .vertical(false)
        .barOverlap(true)
        .barMode(BarMode.Fixed)
        .barBackgroundColor(Color.Transparent)
        .animationDuration(0)
        .barFloatingStyle({
          barWidth: { mediumWidth: 350, largeWidth: 392 },
          systemMaterialEffect: {
            materialType: hdsMaterial.MaterialType.IMMERSIVE,
            materialLevel: hdsMaterial.MaterialLevel.ADAPTIVE
          }
        })
        .onSelected((index: number): void => {
          this.selectTab(index);
        })
        .onChange((index: number): void => {
          this.onTabChanged(index);
        })
        .layoutWeight(1)
        .width('100%')

        ProfileSheets({
          isCurrent: (): boolean => this.rootActive(),
          onDismissed: this.resumeLanguage,
          onCopyUrl: (url: string): void => {
            copySubscriptionUrl(url).then((message: string): void => this.showToast(message));
          },
          forms: this.forms,
          preferType: this.sheetPreferType(),
          catalog: this.catalog,
          session: this.session,
          controller: this.runtime.profileCtrl,
          onManage: (): void => { this.switchTab(2); }
        })

        Column()
          .height(0)
          .bindSheet(this.showGlobalExitSheet, this.buildGlobalExitSheet(), {
            title: { title: tr('select_global_node') },
            onWillSpringBackWhenDismiss: skipSheetSpringBack,
            onWillDismiss: (): void => {
              this.showGlobalExitSheet = false;
            },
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
