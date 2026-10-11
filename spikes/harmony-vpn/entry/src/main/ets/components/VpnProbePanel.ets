import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import { vpnProbeController } from '../vpn/ProbeController';

@Component
export struct VpnProbePanel {
  @State private status: string = 'VPN probe: NOT RUN';

  aboutToAppear(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    vpnProbeController.attach(context.filesDir, (value: string) => { this.status = value; });
  }

  aboutToDisappear(): void {
    vpnProbeController.detach();
  }

  // Compact layout: every control fits one phone screen; buttons wrap. The full
  // status is also mirrored to hilog (tag VpnStatus) for scripted observation.
  build() {
    Column({ space: 4 }) {
      Text('VPN lifecycle probe (192.0.2.1/32 + injected /32s only; no default route or DNS)').fontSize(11)
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(4), cross: LengthMetrics.vp(4) } }) {
        Button('Start').id('vpn-start').fontSize(11).height(28).onClick(() => vpnProbeController.start())
        Button('Stop').id('vpn-stop').fontSize(11).height(28).onClick(() => vpnProbeController.cancel())
        Button('Start+cancel').id('vpn-cancel-start').fontSize(11).height(28).onClick(() => vpnProbeController.start(true))
        Button('Platform stop').id('vpn-force-stop').fontSize(11).height(28)
          .onClick(() => vpnProbeController.stopUnconfirmed())
        Button('UDP echo').id('tun-echo-send').fontSize(11).height(28).onClick(() => vpnProbeController.sendEcho())
        Button('TCP ctl').id('tcp-ui-control').fontSize(11).height(28).onClick(() => vpnProbeController.sendTcpControls())
        Button('DNS UDP').id('udp-dns').fontSize(11).height(28).onClick(() => vpnProbeController.sendDnsProbe())
        Button('Sys DNS').id('sys-dns').fontSize(11).height(28).onClick(() => vpnProbeController.sendSystemDns())
        Button('HTTP trace').id('http-ui-trace').fontSize(11).height(28).onClick(() => vpnProbeController.sendHttpTrace())
        Button('HTTP v6').id('http-ui-trace6').fontSize(11).height(28).onClick(() => vpnProbeController.sendHttpTrace6())
        Button('Ctl semantics').id('control-semantics').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlSemantics())
        Button('Ctl reconnect').id('control-reconnect').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlReconnects(0))
        Button('Ctl reconnect slow').id('control-reconnect-slow').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlReconnects(500))
        Button('Ctl connect').id('control-connect').fontSize(11).height(28).onClick(() => vpnProbeController.controlConnect())
        Button('Ctl snapshot').id('control-snapshot').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlRequest('snapshot', false))
        Button('Ctl stop').id('control-stop').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlRequest('stop', false))
        Button('Ctl disconnect').id('control-disconnect').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlDisconnect())
        Button('Ctl stale').id('control-stale').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlRequest('snapshot', true))
        Button('Ctl bad frame').id('control-badframe').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlBadFrame())
        Button('Kill Ext').id('control-kill-ext').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlRequest('kill', false))
        Button('Kill UI').id('ui-kill-self').fontSize(11).height(28).onClick(() => vpnProbeController.killUiProcess())
        Button('Subscribe').id('control-subscribe').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlSubscribe())
        Button('Stress on').id('control-stress-start').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlRequest('stress-start', false))
        Button('Stress off').id('control-stress-stop').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlRequest('stress-stop', false))
        Button('Stuck on').id('control-stuck').fontSize(11).height(28).onClick(() => vpnProbeController.controlStuck(true))
        Button('Stuck off').id('control-stuck-close').fontSize(11).height(28)
          .onClick(() => vpnProbeController.controlStuck(false))
        Button('Sock start').id('vpn-socket-start').fontSize(11).height(28)
          .onClick(() => vpnProbeController.socketStart(false))
        Button('Sock start bare').id('vpn-socket-start-bare').fontSize(11).height(28)
          .onClick(() => vpnProbeController.socketStart(true))
        Button('Sock stop').id('vpn-socket-stop').fontSize(11).height(28)
          .onClick(() => vpnProbeController.socketStop())
        Button('Perf').id('perf-run').fontSize(11).height(28).onClick(() => vpnProbeController.perfRun())
        Button('Idle probe').id('vpn-idle-probe').fontSize(11).height(28)
          .onClick(() => vpnProbeController.idleProbe())
        Button('Store seal').id('store-seal').fontSize(11).height(28)
          .onClick(() => vpnProbeController.storeAction('seal'))
        Button('Store drop key').id('store-drop-key').fontSize(11).height(28)
          .onClick(() => vpnProbeController.storeAction('drop-key'))
        Button('Store tamper').id('store-tamper').fontSize(11).height(28)
          .onClick(() => vpnProbeController.storeAction('tamper'))
        Button('Store status').id('store-status').fontSize(11).height(28)
          .onClick(() => vpnProbeController.storeAction('status'))
      }
      Text(this.status).id('vpn-status').fontSize(10).width('100%')
    }.width('100%').padding(8)
  }
}
