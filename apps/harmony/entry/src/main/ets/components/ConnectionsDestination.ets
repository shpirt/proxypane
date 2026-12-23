import { SheetRequests } from '../control/SheetRequests';
import { readFilter, writeFilter } from '../control/DisplayPreferences';
import { LengthMetrics, SymbolGlyphModifier } from '@kit.ArkUI';
import {
  tr, ConnectionArgs, ConnectionCounts, ConnectionRecord, ConnectionSortMode, ConnectionStateFilter, countConnections,
  emptyConnectionsState, filterAndSortConnections, UiConnectionsController, UiConnectionsState
} from '@proxypane/contract';
import { isMediumOrLarger, ThemeColors, ThemeMotion } from '../theme/ThemeTokens';
import { ConnectionDetailSheet } from './ConnectionDetailSheet';
import { ConnectionsPage } from './ConnectionsPage';
import { SheetHeader } from './SheetHeader';
import { ToolbarAction } from './ToolbarAction';
import { UtilityHeader } from './UtilityHeader';

// Preserve tools when navigating away and back. Details belong to one mounted destination.
@ObservedV2
export class ConnectionsPresentation {
  @Trace view: UiConnectionsState = emptyConnectionsState();
  @Trace sort: ConnectionSortMode = 'date';
  @Trace searchOpen: boolean = false;
  @Trace query: string = '';
  @Trace paused: boolean = false;
}

@ComponentV2
export struct ConnectionsDestination {
  @Require @Param widthBp: WidthBreakpoint;
  @Require @Param connected: boolean;
  @Require @Param featureEnabled: boolean;
  @Require @Param model: ConnectionsPresentation;
  @Local private tab: ConnectionStateFilter = readFilter();
  @Local private showDetail: boolean = false;
  @Local private detailId: string = '';
  private readonly requests: SheetRequests<string> = new SheetRequests<string>();
  @Event isCurrent: () => boolean = (): boolean => true;
  @Param controller: UiConnectionsController | undefined = undefined;
  @Event currentSession: () => string = (): string => '';
  @Event onPauseChange: () => void = (): void => {};
  @Event onBack: () => void = (): void => {};
  @Event onReturnHome: () => void = (): void => {};
  @Event notify: (message: string) => void = (): void => {};
  @Event onCopy: (label: string, text: string) => void = (): void => {};

  private counts(): ConnectionCounts {
    return countConnections(this.model.view.records);
  }

  private detail(): ConnectionRecord | undefined {
    return this.model.view.records.find((record: ConnectionRecord): boolean => record.id === this.detailId);
  }

  @Monitor('model.view')
  private closeMissingDetail(): void {
    if (this.showDetail && !this.detail()) {
      this.showDetail = false;
    }
  }

  private openDetail(id: string): void {
    if (!this.requests.openNow(id, !!this.detailId, this.showDetail)) return;
    this.detailId = id;
    this.showDetail = true;
  }

  private detailDismissed(): void {
    if (this.showDetail) return;
    const next = this.requests.take();
    if (this.isCurrent() && this.connected && this.featureEnabled) {
      // Recompute the index only on dismissal. Rates, order and visibility can change under the sheet.
      const rows = filterAndSortConnections(this.model.view.records, this.tab, this.model.query, this.model.sort);
      if (next && rows.some((record: ConnectionRecord): boolean => record.id === next)) {
        this.detailId = next;
        this.showDetail = true;
        return;
      }
      const index = rows.findIndex((record: ConnectionRecord): boolean => record.id === this.detailId);
      if (index < 0 || !focusControl.requestFocus(`conn-row-${index}`)) {
        focusControl.requestFocus(`conn-tab-${this.tab}`);
      }
    }
    this.detailId = '';
  }

  private change(args: ConnectionArgs): void {
    if (this.model.view.busy || !this.currentSession() || (args.action === 'close' && !args.id)) return;
    if (args.action === 'close_all' && this.model.view.failures > 0) {
      this.notify(tr('refresh_before_close'));
      return;
    }
    this.controller?.change(args).catch(() => { this.notify(tr('operation_failed_try_again')); });
  }

  private confirmCloseAllConnections(): void {
    const session = this.currentSession();
    const activeCount = this.counts().active;
    if (activeCount <= 0 || !session) {
      return;
    }
    this.getUIContext().showAlertDialog({
      message: tr('close_all_active_connections'),
      primaryButton: { value: tr('cancel'), action: (): void => {} },
      secondaryButton: {
        value: tr('close_all'),
        fontColor: ThemeColors.statusError,
        action: (): void => {
          if (this.currentSession() === session) this.change({ action: 'close_all' });
        }
      }
    });
  }

  @Builder
  private detailHeader() {
    Row() {
      SheetHeader({
        title: tr('connection_details'),
        cancelId: 'conn-detail-cancel-btn',
        onCancel: (): void => { this.showDetail = false; }
      })
    }
    .width('100%')
  }

  @Builder
  private buildConnectionDetailSheet() {
    ConnectionDetailSheet({
      connection: this.detail(),
      nowMs: this.model.view.nowMs,
      busy: this.model.view.busy,
      onCopy: (label: string, value: string): void => {
        this.onCopy(label, value);
      },
      onCloseConnection: (id: string): void => {
        this.change({ action: 'close', id: id });
      }
    })
  }

  @Builder
  private buildConnectionsMoreMenu() {
    Menu() {
      MenuItemGroup({ header: tr('sort_by') }) {
        MenuItem({
          content: tr('newest_first'),
          symbolEndIcon: this.model.sort === 'date' ?
            new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([ThemeColors.accentText]) : undefined
        })
          .id('conn-sort-date')
          .onClick((): void => {
            this.model.sort = 'date';
          })

        MenuItem({
          content: tr('speed'),
          symbolEndIcon: this.model.sort === 'rate' ?
            new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([ThemeColors.accentText]) : undefined
        })
          .id('conn-sort-rate')
          .onClick((): void => {
            this.model.sort = 'rate';
          })

        MenuItem({
          content: tr('total_traffic'),
          symbolEndIcon: this.model.sort === 'total' ?
            new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([ThemeColors.accentText]) : undefined
        })
          .id('conn-sort-total')
          .onClick((): void => {
            this.model.sort = 'total';
          })
      }

      MenuItemGroup() {
        if (this.tab === 'active' || this.tab === 'all') {
          MenuItem({ content: tr('close_all_connections') })
            .id('conn-menu-close-all')
            .contentFontColor(this.counts().active > 0 ? ThemeColors.statusError : ThemeColors.textMuted)
            .enabled(this.counts().active > 0 && !this.model.view.busy && this.model.view.failures === 0)
            .onClick((): void => {
              this.confirmCloseAllConnections();
            })
        }
        if (this.tab === 'closed' || this.tab === 'all') {
          MenuItem({ content: tr('clear_closed_connections') })
            .id('conn-menu-clear-closed')
            .contentFontColor(this.counts().closed > 0 ? ThemeColors.statusError : ThemeColors.textMuted)
            .enabled(this.counts().closed > 0 && !this.model.view.busy)
            .onClick((): void => {
              this.change({ action: 'clear_closed' });
            })
        }
      }
    }
    .menuItemGroupDivider({
      strokeWidth: LengthMetrics.vp(1),
      color: ThemeColors.divider,
      startMargin: LengthMetrics.vp(12),
      endMargin: LengthMetrics.vp(12)
    })
  }

  @Builder
  private buildConnectionsNavMenus() {
    Row({ space: isMediumOrLarger(this.widthBp) ? 8 : 3 }) {
      Row() {
        ToolbarAction({
          icon: $r('sys.symbol.magnifyingglass'),
          iconSize: 18,
          selected: this.model.searchOpen
        })
      }
      .id('conn-search-toggle-btn')
      .focusable(true)
      .accessibilitySelected(this.model.searchOpen)
      .width(44)
      .height(44)
      .justifyContent(FlexAlign.Center)
      .enabled(this.connected && this.featureEnabled)
      .opacity(this.connected && this.featureEnabled ? 1 : 0.45)
      .accessibilityText(this.model.searchOpen ? tr('close_search') : tr('search_connections'))
      .onClick((): void => {
        this.getUIContext().animateTo({ curve: ThemeMotion.springSnappy() }, (): void => {
          this.model.searchOpen = !this.model.searchOpen;
          if (!this.model.searchOpen) {
            this.model.query = '';
          }
        });
      })

      Row() {
        ToolbarAction({
          icon: this.model.paused ? $r('sys.symbol.play') : $r('sys.symbol.pause'),
          iconSize: 16,
          selected: this.model.paused
        })
      }
      .id('conn-pause-toggle-btn')
      .focusable(true)
      .accessibilitySelected(this.model.paused)
      .width(44)
      .height(44)
      .justifyContent(FlexAlign.Center)
      .enabled(this.connected && this.featureEnabled)
      .opacity(this.connected && this.featureEnabled ? 1 : 0.45)
      .accessibilityText(this.model.paused ? tr('resume_updates') : tr('pause_updates'))
      .onClick((): void => {
        this.model.paused = !this.model.paused;
        this.onPauseChange();
        if (this.model.paused) {
          this.notify(tr('updates_paused'));
        } else {
          this.notify(tr('live_updates_resumed'));
        }
      })

      Row() {
        ToolbarAction({
          icon: $r('sys.symbol.dot_grid_1x2'),
          iconSize: 18,
          selected: this.model.sort !== 'date'
        })
      }
      .id('conn-more-menu-btn')
      .focusable(true)
      .accessibilitySelected(this.model.sort !== 'date')
      .width(44)
      .height(44)
      .justifyContent(FlexAlign.Center)
      .enabled(this.connected && this.featureEnabled)
      .opacity(this.connected && this.featureEnabled ? 1 : 0.45)
      .accessibilityText(tr('more_actions'))
      .bindMenu(
        this.connected && this.featureEnabled ?
          this.buildConnectionsMoreMenu() : undefined
      )
    }
    .height(44)
    .alignItems(VerticalAlign.Center)
  }

  build() {
    Column() {
      UtilityHeader({
        widthBp: this.widthBp, page: 'connections', onBack: (): void => { this.onBack(); }
      }) {
        this.buildConnectionsNavMenus()
      }
      ConnectionsPage({
        widthBp: this.widthBp,
        isConnected: this.connected,
        connectionsEnabled: this.featureEnabled,
        connections: this.model.view.records,
        nowMs: this.model.view.nowMs,
        loading: this.model.view.loading,
        refreshFailed: this.model.view.failures > 0 && (this.model.view.failures >= 2 ||
          !this.model.view.hasSnapshot || this.model.paused),
        hasSnapshot: this.model.view.hasSnapshot,
        busy: this.model.view.busy,
        tab: this.tab,
        sortMode: this.model.sort,
        searchOpen: this.model.searchOpen,
        searchQuery: this.model.query,
        onChangeTab: (tab: ConnectionStateFilter): void => {
          if (writeFilter(tab)) {
            this.tab = tab;
          } else {
            this.notify(tr('operation_failed_try_again'));
          }
        },
        onSearchQueryChange: (q: string): void => {
          this.model.query = q;
        },
        onClearSearch: (): void => {
          this.model.query = '';
          this.model.searchOpen = false;
        },
        onReload: (): void => {
          this.controller?.refresh();
        },
        onOpenDetail: (id: string): void => { this.openDetail(id); },
        onCloseConnection: (id: string): void => {
          this.change({ action: 'close', id: id });
        },
        onReturnHome: (): void => {
          this.onReturnHome();
        }
      })
      .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .bindSheet(this.showDetail, this.buildConnectionDetailSheet(), {
      title: (): void => { this.detailHeader(); },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      onWillDismiss: (action: DismissSheetAction): void => {
        this.showDetail = false;
        action.dismiss();
      },
      showClose: false,
      backgroundColor: ThemeColors.bgCanvas,
      onDisappear: (): void => { this.detailDismissed(); }
    })
  }
}
