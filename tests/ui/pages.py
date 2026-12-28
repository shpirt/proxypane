"""Seed offline data ports only in a disposable T3 archive."""
from pathlib import Path
import shutil


def replace(path, anchor, replacement):
    text = path.read_text()
    if text.count(anchor) != 1:
        raise ValueError(f'Unexpected {path.name} fixture anchor: {anchor}')
    path.write_text(text.replace(anchor, replacement))


def inject_pages(app, fixture):
    root = app / 'entry/src/main/ets'
    preferences = root / 'control/DisplayPreferences.ets'
    if not preferences.is_file():
        raise ValueError('Pages requires V2 display preferences. Use the matching test revision for older controls.')
    if fixture == 'medium':
        # A 2880 px landscape window lays out at 800 vp. Assert the observed breakpoint in the suite.
        anchor = 'onWindowStageCreate(windowStage: window.WindowStage): void {'
        replace(root / 'entryability/EntryAbility.ets', anchor, anchor + '\n    windowStage.setCustomDensity(3.6);')
    if fixture == 'unclipped':
        replace(root / 'components/ConnectionsPage.ets', '.clip(true)', '.clip(false)')
    shutil.copyfile(Path(__file__).with_suffix('.ets'), root / 'control/UITestPages.ets')
    shutil.copyfile(app / 'entry/src/ohosTest/ets/test/MonitoringSignals.ets', root / 'control/MonitoringSignals.ets')
    shutil.copyfile(app / 'entry/src/ohosTest/ets/test/SettingsSignals.ets', root / 'control/SettingsSignals.ets')
    # Replay one entry request during the real exit, without relying on animation duration.
    for page, key, request, shown in (
            ('ConnectionsDestination', 'detail', "this.openDetail('item0')", 'this.showDetail'),
            ('NodesTab', 'sort', 'this.showNodeSortSheet = true', 'this.showNodeSortSheet'),
            ('ProfileSheets', 'profile',
             "this.forms.open(this.forms.sheet.kind === 'add' ? 'add' : 'switch')", 'this.forms.sheet.presented()'),
            ('SettingsTab', 'settings',
             "if (this.activeSheet === SettingsSheet.Probe) { this.openSheet(SettingsSheet.Probe, 'settings-probe-url-row'); } "
             "else { this.openSheet(SettingsSheet.Dns, 'settings-dns-row'); }", 'this.showSheet'),
            ('AppProxyPage', 'manual', 'this.openAdd(true)', 'this.showManualBundleSheet')):
        owner = root / f'components/{page}.ets'
        owner.write_text("import { settingsSignals } from '../control/SettingsSignals';\n" + owner.read_text())
        if page in ('SettingsTab', 'AppProxyPage'):
            replace(owner, '        this.draft.close();', '        this.draft.close();\n        settingsSignals().dismissals++;')
        anchor = '      onWillDismiss: (): void => {'
        replace(owner, anchor, f"""      onWillDisappear: (): void => {{
        const signals = settingsSignals();
        signals.visibleSheet = '';
        if (signals.reopen !== '{key}') return;
        Promise.resolve().then((): void => {{
          {request};
          // A deferred request would eventually appear too. Require synchronous acceptance.
          if ({shown}) signals.reopen = '';
        }});
      }},
      onAppear: (): void => {{ settingsSignals().visibleSheet = '{key}'; }},
""" + anchor)
    # Observe the focused row's native caret only for the lifetime of this sheet.
    proxy = root / 'components/AppProxyPage.ets'
    focus = 'this.manualFocus = row.item.id;'
    replace(proxy, focus, focus + ' settingsSignals().manualController = row.item.controller;')
    replace(proxy, "signals.visibleSheet = '';", "signals.visibleSheet = '';\n        signals.manualController = undefined;")
    # A01 exercises a rejected first import without opening the system document picker.
    replace(root / 'control/ProfileBinding.ets', 'pickProfile(ports.context)',
            "Promise.resolve<PickedJsonFile>({ name: 'invalid.json', content: '{' })")
    contract = app.parents[1] / 'modules/contract'
    # A minute rollover must not alter the adjacent card between captures.
    replace(contract / 'UiConnectionsController.ts', 'this.state.nowMs = Date.now();',
            'this.state.nowMs = 1700000120000;')
    nodes = contract / 'UiNodesController.ts'
    replace(nodes, 'this.offlineNodeGroups = visibleOffline;', """this.offlineNodeGroups = visibleOffline;
    this.nodeLatencyMap = { Atlas: { status: 'timeout', delayMs: null, errorCode: '' } };""")
    permission = root / 'notification/HarmonyNotificationPort.ets'
    check = 'async isEnabled(): Promise<boolean> {'
    replace(permission, check + '\n    return await notificationManager.isNotificationEnabled();', check + """
    if (settingsSignals().permissionFailure) throw new Error('Simulated permission failure');
    return false;""")
    replace(permission, """    const setting = await notificationManager.openNotificationSettingsWithResult(this.context);
    if (typeof setting?.notificationEnabled === 'boolean') {
      return setting.notificationEnabled;
    }
    return await notificationManager.isNotificationEnabled();""", """    const signals = settingsSignals();
    signals.notificationVisits++;
    return signals.notificationVisits % 2 === 1;""")
    permission.write_text("import { settingsSignals } from '../control/SettingsSignals';\n" + permission.read_text())
    # Exercise the real reader, automatic timer, pagination and presentation.
    runtime = root / 'control/EntryRuntime.ets'
    replace(runtime, 'this.client.connected && this.isSessionConnected() ? this.client.currentEpoch :',
            'monitoringSignals().longLogs ? "sample" :')
    replace(runtime, 'this.client.pullLogs(cursor, limit)', 'logSample(cursor, limit)')
    replace(runtime, 'this.client.pullLogs(cursor, 1, true)',
            'Promise.resolve({ entries: [], nextSeq: cursor, dropped: 0, clearedThrough: cursor })')
    validation = "this.profiles ? this.profiles.validate(policy, ref) : 'store_error'"
    replace(runtime, validation, f"""{{
        const signals = uiSignals();
        const refusal = signals.nextPolicyError;
        signals.nextPolicyError = '';
        if (refusal) return refusal;
        return {validation};
      }}""")
    replace(runtime, "readHistory: (): ProcessGroup[] => readLifecycleLog(this.context?.filesDir)", "readHistory: (): ProcessGroup[] => historySample()")
    replace(runtime, 'connectionSession(): string {', """connectionSession(): string {
    if (monitoringSignals().connections) return 'sample';""")
    replace(runtime, 'this.client.listConnections(current)', 'connectionsSample()')
    replace(runtime, 'this.client.changeConnections(args)', 'rejectClose(args)')
    replace(runtime, 'this.client.connectionCounts()', 'Promise.resolve({ active: 2, closed: 1, all: 3 })')
    runtime.write_text("import { uiSignals } from './UiSignals';\n"
                       "import { monitoringSignals } from './MonitoringSignals';\n"
                       "import { connectionsSample, rejectClose, historySample, logSample } from './UITestPages';\n" + runtime.read_text())
    index = root / 'pages/Index.ets'
    index.write_text("import { monitoringSignals } from '../control/MonitoringSignals';\n" + index.read_text())
    inject_home(index)
    replace(index, 'connected: this.session.online(),\n          ended:',
            'connected: monitoringSignals().longLogs,\n          ended:')
    # Observe presentation requests without exporting files or changing the clipboard.
    replace(index, "this.copyPlainText(tr('visible_logs'), text);",
            "monitoringSignals().share = text.includes('sample.example') ? 'copy' : 'empty';")
    replace(index, 'onExport: (): void => { this.exportDiagnostics(); }',
            "onExport: (): void => { monitoringSignals().share = 'export'; }")
    toast = 'this.getUIContext().getPromptAction().showToast({ message: message, duration: 1800 });'
    replace(index, toast, toast + "\n      monitoringSignals().toast = message;"
            "\n      uiSignals().policyToasts?.push(message);")
    # Pages tests never touch the installed app's persisted preferences.
    preferences.write_text("""import { ConnectionStateFilter, LanguagePreference } from '@proxypane/contract';
import { uiSignals } from './UiSignals';

export function readLanguage(): LanguagePreference { return uiSignals().language; }
export function readFilter(): ConnectionStateFilter { return uiSignals().filter; }
export function writeLanguage(value: LanguagePreference): boolean {
  uiSignals().language = value;
  return true;
}
export function writeFilter(value: ConnectionStateFilter): boolean {
  uiSignals().filter = value;
  return true;
}
""")
    replace(index, 'connected: this.session.online(),\n          featureEnabled:',
            "connected: monitoringSignals().connections,\n          featureEnabled:")
    inject_width(root)


def inject_home(index):
    index.write_text("import { homeSample } from '../control/UITestPages';\n" + index.read_text())
    replace(index, '  aboutToAppear(): void {', '''  private readonly sampleHome = (phase: string): void => {
    const state = this.runtime.sessionCtrl?.snapshot();
    if (!state || this.catalog.profiles.length !== 2) throw new Error('Missing home fixture');
    const refreshing = phase === 'refreshing';
    const catalog = this.runtime.profileCtrl?.snapshot();
    if (!catalog) throw new Error('Missing profile controller');
    const running = catalog.profiles[['refreshing', 'mismatch', 'revision', 'syncing', 'stopping'].includes(phase) ? 1 : 0];
    if (phase === 'revision') {
      // Advance only the local subscription, keeping the service on its original revision.
      const updated = JSON.parse(JSON.stringify(catalog)) as UiProfileState;
      const subscription = updated.profiles[1];
      if (!subscription.current || !subscription.quota) throw new Error('Missing subscription details');
      subscription.current.rev++;
      subscription.quota.total = 654;
      this.catalog = new ProfileSnapshot(updated);
    } else if (refreshing || phase === 'mismatch' || phase === 'offline') {
      if (refreshing) {
        catalog.profileBusy = true;
        catalog.writeBlocked = true;
      }
      this.catalog = new ProfileSnapshot(catalog);
    }
    homeSample(state, refreshing ? 'mismatch' : phase, running);
    // Hold all other inputs fixed so only the traffic fields can invalidate their own text.
    if (phase === 'tick') {
      this.traffic.update(state);
      return;
    }
    this.syncSessionState(state);
    if (phase === 'ended') {
      this.session.displayStatus = state.connectionStatus;
    } else if (phase !== 'offline') {
      // The offline coordinator still derives these values from its real state.
      this.session.active = true;
      this.session.displayStatus = state.connectionStatus;
      this.session.canStart = false;
      this.session.canCancel = phase === 'starting';
      this.session.canStop = true;
    }
  };

  aboutToAppear(): void {''')
    for action in ('on', 'off'):
        anchor = f"context.eventHub.{action}('pp:configuration', this.updateLanguage);"
        replace(index, anchor, anchor + f"\n    context.eventHub.{action}('ui-home-sample', this.sampleHome);")


def inject_signals(root):
    shutil.copyfile(root.parents[1] / 'ohosTest/ets/test/UiSignals.ets', root / 'control/UiSignals.ets')


def inject_width(root):
    inject_signals(root)
    index = root / 'pages/Index.ets'
    index.write_text("import { uiSignals } from '../control/UiSignals';\n" + index.read_text())
    replace(index, 'return this.breakpoint !== undefined ? this.breakpoint.widthBreakpoint : WidthBreakpoint.WIDTH_SM;',
            """const width = this.breakpoint !== undefined ? this.breakpoint.widthBreakpoint : WidthBreakpoint.WIDTH_SM;
    uiSignals().width = width >= WidthBreakpoint.WIDTH_LG ? 'lg' :
      (width >= WidthBreakpoint.WIDTH_MD ? 'md' : 'sm');
    return width;""")
