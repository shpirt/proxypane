import { vpnExtension } from '@kit.NetworkKit';
import { HarmonyTunnel } from '@proxypane/vpn/HarmonyTunnel';
import { ResourceSessionDriver, SessionCoordinator } from '@proxypane/vpn';
import { Cancellation, SessionDriver, SessionPreparation } from '@proxypane/contract';

class CompileDriver implements SessionDriver {
  async start(profileRef: string, cancellation: Cancellation): Promise<void> {
    await cancellation.whenCancelled;
  }
  async release(): Promise<void> {}
}

// Compile the platform boundary without creating a real VPN in this test page.
export function compilePlatform(factory: () => vpnExtension.VpnConnection,
  config: vpnExtension.VpnConfig): HarmonyTunnel {
  return new HarmonyTunnel(factory, config);
}

export function compileDriver(preparation: SessionPreparation): SessionCoordinator {
  return new SessionCoordinator(new ResourceSessionDriver(preparation));
}

@Entry
@Component
struct Index {
  private coordinator: SessionCoordinator = new SessionCoordinator(new CompileDriver());
  @State stateText: string = 'compile harness';

  build() {
    Column() {
      Text(this.stateText)
      Button('Start').onClick(() => {
        this.stateText = this.coordinator.start('compile', 'fixture').state;
      })
      Button('Stop').onClick(async () => {
        this.stateText = (await this.coordinator.stop()).state;
      })
    }
  }
}
