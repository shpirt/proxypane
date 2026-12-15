import { SymbolGlyphModifier } from '@kit.ArkUI';
import { CoreDescriptor, LogLevel, LogRow, UiLogState, visibleLogRows } from '@proxypane/contract';
import { copyLogRows, HistoryView, LogSession } from '../control/LogSession';
import { isMediumOrLarger, panelPadding, standardContentMaxWidth, ThemeMotion } from '../theme/ThemeTokens';
import { LogsPage } from './LogsPage';
import { ProcessLogPanel } from './ProcessLogPanel';
import { ToolbarAction } from './ToolbarAction';
import { UtilityHeader } from './UtilityHeader';

@Component
struct HistoryPanel {
  @Require @Prop widthBp: WidthBreakpoint;
  @Require @Prop bottomInset: number;
  @Require @Prop connected: boolean;
  @Require @Prop coreDescriptor: CoreDescriptor;
  @Require @Prop exporting: boolean;
  session: LogSession | undefined = undefined;
  notify: (message: string) => void = (): void => {};
  onExport: () => void = (): void => {};
  @State private history: HistoryView = { groups: [], failed: false, liveKey: '' };
  private detach?: () => void;

  aboutToAppear(): void {
    this.detach = this.session?.watchHistory((history: HistoryView): void => { this.history = history; });
  }

  aboutToDisappear(): void {
    this.detach?.();
  }

  private clear(): void {
    try {
      this.session?.clearHistory();
    } catch (_error) {
      this.notify('清空进程记录失败');
    }
  }

  build() {
    ProcessLogPanel({
      widthBp: this.widthBp,
      bottomInset: this.bottomInset,
      groups: this.history.groups,
      liveKey: this.connected ? this.history.liveKey : '',
      readFailed: this.history.failed,
      coreDescriptor: this.coreDescriptor,
      onRefresh: (): void => { this.session?.refreshHistory(); },
      onClear: (): void => { this.clear(); },
      exporting: this.exporting,
      onExport: this.onExport
    })
  }
}

@Component
export struct LogDestination {
  @Require @Prop widthBp: WidthBreakpoint;
  @Require @Prop bottomInset: number;
  @Require @Prop connected: boolean;
  @Require @Prop ended: boolean;
  @Require @Prop coreDescriptor: CoreDescriptor;
  @Require @Prop exporting: boolean;
  @Require @Prop page: string;
  session: LogSession | undefined = undefined;
  onBack: () => void = (): void => {};
  onOpenHistory: () => void = (): void => {};
  onExport: () => void = (): void => {};
  notify: (message: string) => void = (): void => {};
  onCopy: (text: string) => void = (): void => {};
  @State private logView: UiLogState = { entries: [], missed: 0, failed: false, cleared: false };
  @State private logFilter: LogLevel | 'all' = 'all';
  @State private logSearch: string = '';
  @State private logSearchOpen: boolean = false;
  @State private processOpen: boolean = false;
  @State private autoPullLogs: boolean = false;
  private detach?: () => void;

  aboutToAppear(): void {
    if (this.page !== 'logs' || !this.session) return;
    this.autoPullLogs = this.session.automatic;
    this.detach = this.session.watchWindow((view: UiLogState): void => { this.logView = view; });
  }

  aboutToDisappear(): void {
    this.detach?.();
  }

  private rows(): LogRow[] {
    return visibleLogRows(this.logView.entries, this.logFilter, this.logSearch);
  }

  @Builder
  private buildProcessPanel() {
    HistoryPanel({
      widthBp: this.widthBp, bottomInset: this.bottomInset, connected: this.connected, session: this.session,
      coreDescriptor: this.coreDescriptor, exporting: this.exporting, notify: this.notify,
      onExport: (): void => { this.confirmExport(); }
    })
  }

  private confirmExport(): void {
    this.confirmLogSharing('导出诊断包？', '导出', (): void => { this.onExport(); });
  }

  private confirmLogSharing(title: string, action: string, onConfirm: () => void): void {
    this.getUIContext().showAlertDialog({
      title: title,
      message: '日志未经脱敏，可能包含敏感信息，请谨慎分享。',
      primaryButton: { value: '取消', action: (): void => {} },
      secondaryButton: { value: action, action: onConfirm }
    });
  }

  @Builder
  private buildLogMenu() {
    Menu() {
      MenuItem({ content: '复制可见日志', symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.square_and_square')) })
        .id('copy-visible-logs-btn')
        .enabled(this.rows().length > 0)
        .onClick((): void => {
          const text = copyLogRows(this.rows());
          this.confirmLogSharing('复制日志？', '复制', (): void => { this.onCopy(text); });
        })
      MenuItem({ content: '导出诊断包', symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.square_and_arrow_down')) })
        .id('logs-export-btn')
        .enabled(!this.exporting)
        .onClick((): void => {
          this.confirmExport();
        })
      MenuItem({ content: '清空当前显示', symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.trash')) })
        .id('clear-logs-btn')
        .enabled(this.logView.entries.length > 0)
        .onClick((): void => { this.session?.reader.clear(); })
    }
  }

  private processPanelSelected(): boolean {
    return this.processOpen && isMediumOrLarger(this.widthBp);
  }

  @Builder
  private buildLogActions() {
    Row({ space: isMediumOrLarger(this.widthBp) ? 8 : 3 }) {
      Row() {
        ToolbarAction({
          icon: $r('sys.symbol.diagnostic_analytics'),
          iconSize: isMediumOrLarger(this.widthBp) ? 18 : 20,
          label: isMediumOrLarger(this.widthBp) ? '进程日志' : '',
          selected: this.processPanelSelected()
        })
      }
      .id('process-logs-btn')
      .height(44)
      .focusable(true)
      .accessibilitySelected(this.processPanelSelected())
      .accessibilityText(this.processPanelSelected() ? '收起进程日志' : '查看进程日志')
      .bindTips('进程日志')
      .gesture(LongPressGesture({ repeat: false }).onAction((): void => { this.notify('进程日志'); }))
      .onClick((): void => {
        if (isMediumOrLarger(this.widthBp)) {
          this.processOpen = !this.processOpen;
        } else {
          this.onOpenHistory();
        }
      })
      Row() {
        ToolbarAction({ icon: $r('sys.symbol.magnifyingglass'), selected: this.logSearchOpen })
      }
      .id('logs-search-btn')
      .accessibilitySelected(this.logSearchOpen)
      .focusable(true)
      .width(44).height(44).justifyContent(FlexAlign.Center)
      .accessibilityText(this.logSearchOpen ? '关闭搜索' : '搜索日志')
      .onClick((): void => {
        this.getUIContext().animateTo({ curve: ThemeMotion.springSnappy() }, (): void => {
          this.logSearchOpen = !this.logSearchOpen;
          if (!this.logSearchOpen) {
            this.logSearch = '';
          }
        });
      })
      Row() {
        ToolbarAction({ icon: $r('sys.symbol.dot_grid_1x2') })
      }
      .id('logs-more-btn')
      .focusable(true)
      .width(44).height(44).justifyContent(FlexAlign.Center)
      .accessibilityText('更多操作')
      .bindMenu(this.buildLogMenu())
    }
    .height(44)
  }

  build() {
    if (this.page === 'logs') {
      Column() {
        UtilityHeader({ page: this.page, widthBp: this.widthBp, onBack: this.onBack }) {
          this.buildLogActions()
        }
        Column() {
          LogsPage({
            bottomInset: this.bottomInset,
            widthBp: this.widthBp,
            entries: this.rows(),
            hasEntries: this.logView.entries.length > 0,
            filter: this.logFilter,
            query: this.logSearch,
            searching: this.logSearchOpen,
            split: this.processOpen,
            autoPullLogs: this.autoPullLogs,
            canPullLogs: this.connected,
            serviceEnded: this.ended,
            failed: this.logView.failed,
            cleared: this.logView.cleared,
            onToggleAutoPull: (isOn: boolean): void => {
              this.autoPullLogs = isOn;
              this.session?.setAutomatic(isOn);
            },
            onSearch: (value: string): void => { this.logSearch = value; },
            onFilter: (level: LogLevel | 'all'): void => { this.logFilter = level; },
            onPullLogs: (): void => { this.session?.reader.refresh(); },
            actions: () => { this.buildLogActions(); },
            processPanel: () => { this.buildProcessPanel(); }
          })
        }
        .width('100%')
        .layoutWeight(1)
      }
      .width('100%').height('100%')
      .padding(isMediumOrLarger(this.widthBp) ? { left: 16, right: 16 } : 0)
    } else {
      Column() {
        UtilityHeader({ page: this.page, widthBp: this.widthBp, onBack: this.onBack }) {
          Blank()
        }
        Column() {
          this.buildProcessPanel()
        }
        .width('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
        .layoutWeight(1)
      }
      .width('100%').height('100%')
      .padding(panelPadding(this.widthBp))
    }
  }
}
