import { common } from '@kit.AbilityKit';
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

  build() {
    Column({ space: 8 }) {
      Text('VPN lifecycle probe').fontSize(20)
      Text('Only this app: 192.0.2.1/32 (+ injected LAN endpoint /32); fixed UDP/TCP probes only; no default route or DNS.').fontSize(12)
      Button('Request VPN / create TUN').id('vpn-start').onClick(() => vpnProbeController.start())
      Button('Send local UDP echo').id('tun-echo-send').onClick(() => vpnProbeController.sendEcho())
      Button('UI TCP controls (unprotected)').id('tcp-ui-control').onClick(() => vpnProbeController.sendTcpControls())
      Button('HTTP trace (proxy + direct)').id('http-ui-trace').onClick(() => vpnProbeController.sendHttpTrace())
      Row({ space: 4 }) {
        Button('Ctl connect').id('control-connect').onClick(() => vpnProbeController.controlConnect())
        Button('Ctl snapshot').id('control-snapshot').onClick(() => vpnProbeController.controlRequest('snapshot', false))
        Button('Ctl stop').id('control-stop').onClick(() => vpnProbeController.controlRequest('stop', false))
      }
      Row({ space: 4 }) {
        Button('Ctl disconnect').id('control-disconnect').onClick(() => vpnProbeController.controlDisconnect())
        Button('Ctl stale').id('control-stale').onClick(() => vpnProbeController.controlRequest('snapshot', true))
        Button('Ctl bad frame').id('control-badframe').onClick(() => vpnProbeController.controlBadFrame())
      }
      Row({ space: 4 }) {
        Button('Kill Extension').id('control-kill-ext').onClick(() => vpnProbeController.controlRequest('kill', false))
        Button('Kill UI').id('ui-kill-self').onClick(() => vpnProbeController.killUiProcess())
      }
      Row({ space: 4 }) {
        Button('A').id('close-reply').onClick(() => vpnProbeController.controlRequest('close-reply', false))
        Button('B').id('close-now').onClick(() => vpnProbeController.controlRequest('close-now', false))
        Button('C').id('close-delay').onClick(() => vpnProbeController.controlRequest('close-delay', false))
        Button('D').id('close-shutdown').onClick(() => vpnProbeController.controlRequest('close-shutdown', false))
      }
      Button('Cancel / stop VPN').id('vpn-stop').onClick(() => vpnProbeController.cancel())
      Button('Request then immediately cancel').id('vpn-cancel-start').onClick(() => vpnProbeController.start(true))
      Button('Platform stop (cleanup unknown)').id('vpn-force-stop').onClick(() => vpnProbeController.stopUnconfirmed())
      Text(this.status).id('vpn-status').fontSize(12).width('100%')
    }.width('100%').padding(8)
  }
}
