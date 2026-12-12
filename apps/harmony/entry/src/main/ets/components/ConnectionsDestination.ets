import { SymbolGlyphModifier } from '@kit.ArkUI';
import {
  ConnectionArgs, ConnectionCounts, ConnectionRecord, ConnectionSortMode, ConnectionStateFilter, countConnections,
  emptyConnectionsState, UiConnectionsController, UiConnectionsState
} from '@proxypane/contract';
import { isMediumOrLarger, ThemeColors, ThemeMotion } from '../theme/ThemeTokens';
import { ConnectionDetailSheet } from './ConnectionDetailSheet';
import { ConnectionsPage } from './ConnectionsPage';
import { ToolbarAction } from './ToolbarAction';
import { UtilityHeader } from './UtilityHeader';

// Preserve tools when navigating away and back. Details belong to one mounted destination.
@Observed
export class ConnectionsPresentation {
  view: UiConnectionsState = emptyConnectionsState();
  sort: ConnectionSortMode = 'date';
  searchOpen: boolean = false;
  query: string = '';
  paused: boolean = false;
}

@Component
export struct ConnectionsDestination {
  @Require @Prop widthBp: WidthBreakpoint;
  @Require @Prop connected: boolean;
  @Require @Prop featureEnabled: boolean;
  @ObjectLink @Watch('closeMissingDetail') model: ConnectionsPresentation;
  @StorageLink('connectionStateFilter') private tab: ConnectionStateFilter = 'active';
  @State private showDetail: boolean = false;
  @State private detailId: string = '';
  controller: UiConnectionsController | undefined = undefined;
  currentSession: () => string = (): string => '';
  onPauseChange: () => void = (): void => {};
  onBack: () => void = (): void => {};
  onReturnHome: () => void = (): void => {};
  notify: (message: string) => void = (): void => {};
  onCopy: (label: string, text: string) => void = (): void => {};

  private counts(): ConnectionCounts {
    return countConnections(this.model.view.records);
  }

  private detail(): ConnectionRecord | undefined {
    return this.model.view.records.find((record: ConnectionRecord): boolean => record.id === this.detailId);
  }

  private closeMissingDetail(): void {
    if (this.showDetail && !this.detail()) {
      this.showDetail = false;
      this.detailId = '';
    }
  }

  private change(args: ConnectionArgs): void {
    if (this.model.view.busy || !this.currentSession() || (args.action === 'close' && !args.id)) return;
    if (args.action === 'close_all' && this.model.view.failures > 0) {
      this.notify('请刷新列表后再断开全部连接');
      return;
    }
    this.controller?.change(args).catch(() => { this.notify('操作未完成，请重试'); });
  }

  private confirmCloseAllConnections(): void {
    const session = this.currentSession();
    const activeCount = this.counts().active;
    if (activeCount <= 0 || !session) {
      return;
    }
    this.getUIContext().showAlertDialog({
      message: '断开全部活跃连接？',
      primaryButton: { value: '取消', action: (): void => {} },
      secondaryButton: {
        value: '全部断开',
        fontColor: ThemeColors.statusError,
        action: (): void => {
          if (this.currentSession() === session) this.change({ action: 'close_all' });
        }
      }
    });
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
      MenuItemGroup({ header: '排序方式' }) {
        MenuItem({
          content: '最新建立',
          symbolEndIcon: this.model.sort === 'date' ?
            new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([ThemeColors.accentText]) : undefined
        })
          .id('conn-sort-date')
          .onClick((): void => {
            this.model.sort = 'date';
          })

        MenuItem({
          content: '实时速率',
          symbolEndIcon: this.model.sort === 'rate' ?
            new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([ThemeColors.accentText]) : undefined
        })
          .id('conn-sort-rate')
          .onClick((): void => {
            this.model.sort = 'rate';
          })

        MenuItem({
          content: '总流量',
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
          MenuItem({ content: '断开全部连接' })
            .id('conn-menu-close-all')
            .contentFontColor(this.counts().active > 0 ? ThemeColors.statusError : ThemeColors.textMuted)
            .enabled(this.counts().active > 0 && !this.model.view.busy && this.model.view.failures === 0)
            .onClick((): void => {
              this.confirmCloseAllConnections();
            })
        }
        if (this.tab === 'closed' || this.tab === 'all') {
          MenuItem({ content: '清空已关闭记录' })
            .id('conn-menu-clear-closed')
            .contentFontColor(this.counts().closed > 0 ? ThemeColors.statusError : ThemeColors.textMuted)
            .enabled(this.counts().closed > 0 && !this.model.view.busy)
            .onClick((): void => {
              this.change({ action: 'clear_closed' });
            })
        }
      }
    }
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
      .accessibilityText(this.model.searchOpen ? '关闭搜索' : '搜索连接')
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
      .accessibilityText(this.model.paused ? '恢复刷新' : '暂停刷新')
      .onClick((): void => {
        this.model.paused = !this.model.paused;
        this.onPauseChange();
        if (this.model.paused) {
          this.notify('已暂停刷新');
        } else {
          this.notify('已恢复实时刷新');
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
      .accessibilityText('更多操作')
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
      Column() {
        UtilityHeader({
          widthBp: this.widthBp, page: 'connections', onBack: (): void => { this.onBack(); }
        }) {
          this.buildConnectionsNavMenus()
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16 })
      Column() {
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
            this.tab = tab;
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
          onOpenDetail: (id: string): void => {
            this.detailId = id;
            this.showDetail = true;
          },
          onCloseConnection: (id: string): void => {
            this.change({ action: 'close', id: id });
          },
          onReturnHome: (): void => {
            this.onReturnHome();
          }
        }) {
          this.buildConnectionsNavMenus()
        }
      }
      .width('100%')
      .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .bindSheet($$this.showDetail, this.buildConnectionDetailSheet(), {
      title: { title: '连接详情' },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: true,
      backgroundColor: ThemeColors.bgCanvas,
      onDisappear: (): void => {
        if (!this.showDetail) this.detailId = '';
      }
    })
  }
}
