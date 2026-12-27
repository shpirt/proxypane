import { SymbolGlyphModifier } from '@kit.ArkUI';
import { tr, CoreDescriptor, LogLevel, LogRow, UiLogState, visibleLogRows } from '@proxypane/contract';
import { copyLogRows, HistoryView, LogSession } from '../control/LogSession';
import { isMediumOrLarger, standardContentMaxWidth, ThemeColors, ThemeMotion, ThemeSpacing } from '../theme/ThemeTokens';
import { LogsPage } from './LogsPage';
import { ProcessLogPanel } from './ProcessLogPanel';
import { RefreshAction, ToolbarAction } from './ToolbarAction';
import { UtilityHeader } from './UtilityHeader';

@ComponentV2
struct HistoryPanel {
  @Require @Param widthBp: WidthBreakpoint;
  @Require @Param bottomInset: number;
  @Require @Param connected: boolean;
  @Require @Param coreDescriptor: CoreDescriptor;
  @Require @Param standalone: boolean;
  @Event onBack: () => void = (): void => {};
  @Param session: LogSession | undefined = undefined;
  @Event notify: (message: string) => void = (): void => {};
  @Local private history: HistoryView = { groups: [], failed: false, liveKey: '' };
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
      this.notify(tr('could_not_clear_process_history'));
    }
  }

  build() {
    ProcessLogPanel({
      widthBp: this.widthBp,
      bottomInset: this.bottomInset,
      standalone: this.standalone,
      onBack: this.onBack,
      groups: this.history.groups,
      liveKey: this.connected ? this.history.liveKey : '',
      readFailed: this.history.failed,
      coreDescriptor: this.coreDescriptor,
      onRefresh: (): void => {
        const view = this.session?.refreshHistory();
        if (view?.failed && view.groups.length > 0) this.notify(tr('process_refresh_failed'));
      },
      onClear: (): void => { this.clear(); }
    })
  }
}

@ComponentV2
export struct LogDestination {
  @Param fontScale: number = 1;
  @Require @Param widthBp: WidthBreakpoint;
  @Require @Param bottomInset: number;
  @Require @Param connected: boolean;
  @Require @Param ended: boolean;
  @Require @Param coreDescriptor: CoreDescriptor;
  @Require @Param exporting: boolean;
  @Require @Param page: string;
  @Param session: LogSession | undefined = undefined;
  @Event onBack: () => void = (): void => {};
  @Event onOpenHistory: () => void = (): void => {};
  @Event onExport: () => void = (): void => {};
  @Event notify: (message: string) => void = (): void => {};
  @Event onCopy: (text: string) => void = (): void => {};
  @Local private logView: UiLogState = { entries: [], missed: 0, failed: false, cleared: false };
  @Local private logFilter: LogLevel | 'all' = 'all';
  @Local private logSearch: string = '';
  @Local private logSearchOpen: boolean = false;
  @Local private processOpen: boolean = false;
  @Local private autoPullLogs: boolean = false;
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
      coreDescriptor: this.coreDescriptor, notify: this.notify,
      standalone: this.page === 'process_logs', onBack: this.onBack
    })
  }

  private confirmLogSharing(title: string, action: string, warning: string, onConfirm: () => void): void {
    this.getUIContext().showAlertDialog({
      title: title,
      message: warning,
      primaryButton: { value: tr('cancel'), action: (): void => {} },
      secondaryButton: { value: action, action: onConfirm }
    });
  }

  @Builder
  private buildLogMenu() {
    Menu() {
      if (!isMediumOrLarger(this.widthBp)) {
        MenuItem({ content: tr('process_logs'), symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.arrow_counterclockwise_clock')) })
          .id('process-logs-menu-item')
          .onClick((): void => { this.onOpenHistory(); })
      }
      MenuItem({ content: tr('copy_visible_logs'), symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.square_and_square')) })
        .id('copy-visible-logs-btn')
        .enabled(this.rows().length > 0)
        .onClick((): void => {
          const text = copyLogRows(this.rows());
          this.confirmLogSharing(tr('confirm_copy_logs'), tr('copy'), tr('log_sharing_warning'), (): void => { this.onCopy(text); });
        })
      MenuItem({ content: tr('export_diagnostics'), symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.square_and_arrow_down')) })
        .id('logs-export-btn')
        .enabled(!this.exporting)
        .onClick((): void => {
          this.confirmLogSharing(tr('confirm_export'), tr('export'), tr('export_log_warning'), (): void => { this.onExport(); });
        })
      MenuItem({ content: tr('clear_view'), symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.trash')) })
        .id('clear-logs-btn')
        .enabled(!this.exporting && this.logView.entries.length > 0)
        .onClick((): void => {
          this.session?.reader.clearDisplay().catch((): void => { this.notify(tr('clear_logs_failed')); });
        })
    }
  }

  private setAutoPull(enabled: boolean): void {
    if (!this.connected || this.autoPullLogs === enabled) return;
    this.autoPullLogs = enabled;
    this.session?.setAutomatic(enabled);
  }

  private updatesDelayed(): boolean {
    return this.connected && this.autoPullLogs && (this.logView.automaticFailures ?? 0) >= 2;
  }

  private setSearchOpen(open: boolean): void {
    this.logSearchOpen = open;
    if (!open) this.logSearch = '';
  }

  @Builder
  private buildSearchAction() {
    Button({ type: ButtonType.Circle }) {
      if (isMediumOrLarger(this.widthBp)) {
        SymbolGlyph($r('sys.symbol.magnifyingglass'))
          .fontSize(18)
          .fontColor([this.logSearchOpen ? ThemeColors.accentText : ThemeColors.textSecondary])
      } else {
        ToolbarAction({ icon: $r('sys.symbol.magnifyingglass'), selected: this.logSearchOpen })
      }
    }
    .id('logs-search-btn')
    .width(44).height(44)
    .padding(0)
    .backgroundColor(Color.Transparent)
    .focusable(true)
    .accessibilitySelected(this.logSearchOpen)
    .accessibilityText(this.logSearchOpen ? tr('close_search') : tr('search_logs'))
    .onClick((): void => {
      this.getUIContext().animateTo({ curve: ThemeMotion.springSnappy() }, (): void => {
        this.setSearchOpen(!this.logSearchOpen);
      });
    })
  }

  @Builder
  private buildLogActions() {
    Row({ space: isMediumOrLarger(this.widthBp) ? 8 : 3 }) {
      if (isMediumOrLarger(this.widthBp)) {
        Row() {
          ToolbarAction({
            icon: $r('sys.symbol.arrow_counterclockwise_clock'),
            label: tr('process_logs'),
            selected: this.processOpen
          })
        }
        .id('process-logs-btn')
        .height(44)
        .focusable(true)
        .accessibilitySelected(this.processOpen)
        .accessibilityText(this.processOpen ? tr('hide_process_logs') : tr('view_process_logs'))
        .onClick((): void => {
          this.getUIContext().animateTo({ duration: 280, curve: Curve.FastOutSlowIn }, (): void => {
            this.processOpen = !this.processOpen;
          });
        })
      } else {
        this.buildSearchAction()
        RefreshAction({
          buttonId: 'logs-pause-toggle-btn',
          available: this.connected,
          paused: !this.autoPullLogs,
          onToggle: (): void => { this.setAutoPull(!this.autoPullLogs); }
        })
      }
      Row() {
        ToolbarAction({ icon: $r('sys.symbol.dot_grid_1x2') })
      }
      .id('logs-more-btn')
      .focusable(true)
      .width(44).height(44).justifyContent(FlexAlign.Center)
      .accessibilityText(tr('more_actions'))
      .bindMenu(this.buildLogMenu())
    }
    .height(44)
  }

  build() {
    if (this.page === 'logs') {
      Column() {
        UtilityHeader({
          page: this.page, widthBp: this.widthBp, onBack: this.onBack,
          delayed: !isMediumOrLarger(this.widthBp) && this.updatesDelayed()
        }) {
          this.buildLogActions()
        }
        Column() {
          LogsPage({
            fontScale: this.fontScale,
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
            readFailed: this.logView.failed && this.logView.automaticFailures === undefined,
            delayed: this.updatesDelayed(),
            cleared: this.logView.cleared,
            onToggleAutoPull: (isOn: boolean): void => { this.setAutoPull(isOn); },
            onSearch: (value: string): void => { this.logSearch = value; },
            onClearSearch: (): void => { this.setSearchOpen(false); },
            onFilter: (level: LogLevel | 'all'): void => { this.logFilter = level; },
            onPullLogs: (): void => { this.session?.reader.refresh(); },
            searchAction: () => { this.buildSearchAction(); },
            processPanel: () => { this.buildProcessPanel(); }
          })
        }
        .width('100%')
        .layoutWeight(1)
      }
      .width('100%').height('100%')
    } else {
      Column() {
        Column() {
          this.buildProcessPanel()
        }
        .width('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
        .layoutWeight(1)
      }
      .width('100%').height('100%')
      .padding(isMediumOrLarger(this.widthBp) ? ThemeSpacing.pageHorizontal : 0)
    }
  }
}
