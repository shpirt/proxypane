import { vpnExtension } from '@kit.NetworkKit';
import bridge from 'libproxypane.so';
import { HarmonyExtensionExit } from '@proxypane/vpn/HarmonyExtensionExit';
import { HarmonyTunnel } from '@proxypane/vpn/HarmonyTunnel';
import { ExtensionSession, NativeCoreResource, NativeSessionBinding, ResourceSessionDriver,
  SessionCoordinator } from '@proxypane/vpn';
import { NativeLogBinding } from '@proxypane/vpn/HarmonyExtensionAssembly';
import {
  Cancellation, ControlSessionClient, ControlTransport, SessionDriver, SessionPreparation
} from '@proxypane/contract';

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

// The Extension assembly's binding: checks NativeSessionBinding and NativeLogBinding against libproxypane.so.
class BridgeSession implements NativeSessionBinding, NativeLogBinding {
  sessionStart(tunFd: number, config: string, workDir: string,
    onProtect: (id: number, fd: number) => void): Promise<void> {
    return bridge.sessionStart(tunFd, config, workDir, onProtect);
  }
  sessionCancel(): void {
    bridge.sessionCancel();
  }
  sessionStop(): Promise<void> {
    return bridge.sessionStop();
  }
  sessionDrain(): Promise<void> {
    return bridge.sessionDrain();
  }
  sessionSettle(id: number, protectedOk: boolean): boolean {
    return bridge.sessionSettle(id, protectedOk);
  }
  sessionLogs(afterSeq: number, limit: number): string {
    return bridge.sessionLogs(afterSeq, limit);
  }
}

export function compileControlClient(factory: () => ControlTransport): ControlSessionClient {
  return new ControlSessionClient(factory);
}

export function compileNativeCore(config: string, workDir: string): NativeCoreResource {
  return new NativeCoreResource(new BridgeSession(), config, workDir);
}

// Placeholder names: this fixture is never installed.
export function compileExtension(preparation: SessionPreparation): ExtensionSession {
  return new ExtensionSession(new ResourceSessionDriver(preparation),
    new HarmonyExtensionExit('com.example.proxypane', 'VpnSessionAbility', () => {}, () => true));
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
