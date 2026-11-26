import bridge from 'libproxypane.so';
import { NativeSessionBinding } from '@proxypane/vpn';
import { NativeControlBinding, NativeLogBinding } from '@proxypane/vpn/HarmonyExtensionAssembly';

/** libproxypane.so's session functions; the compiler checks them against NativeSessionBinding. */
export class BridgeSession implements NativeSessionBinding, NativeLogBinding {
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

/** libproxypane.so's control server functions (native/bridge/control). */
export class BridgeControl implements NativeControlBinding {
  controlServerStart(path: string, ownUid: number,
    onEvent: (kind: string, client: number, peerPid: number, peerUid: number, data: string) => void): boolean {
    return bridge.controlServerStart(path, ownUid, onEvent);
  }

  controlServerSend(client: number, frame: string): boolean {
    return bridge.controlServerSend(client, frame);
  }

  controlServerClose(client: number, reason: string): boolean {
    return bridge.controlServerClose(client, reason);
  }

  controlServerStop(): Promise<string> {
    return bridge.controlServerStop();
  }
}
