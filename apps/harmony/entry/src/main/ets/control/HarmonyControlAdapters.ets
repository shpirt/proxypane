import { controlLog } from '@proxypane/vpn/HarmonyLog';
import {
  ConnectionStatus, ControlSessionClient, ProbeArgs, ProbePage, RoutingMode, ServiceSnapshot,
  SessionIdentity, SessionPolicy, StopResult, TrafficSnapshot, UiNodesClient, UiSessionClientLike, UiSessionCoordinator
} from '@proxypane/contract';
import { LocalSocketTransport } from './LocalSocketTransport';

export function createControlClient(
  coordinator: () => UiSessionCoordinator | undefined,
  observeEpoch: () => void
): ControlSessionClient {
  return new ControlSessionClient(
    (): LocalSocketTransport => new LocalSocketTransport(),
    {
      onStatus: (status: ConnectionStatus, detail?: string): void => {
        controlLog.info('Control status ' + status);
        coordinator()?.observeStatus(status, detail);
      },
      onSnapshot: (snapshot: ServiceSnapshot): void => {
        observeEpoch();
        coordinator()?.observeSnapshot(snapshot);
      },
      onTraffic: (traffic: TrafficSnapshot): void => {
        coordinator()?.observeTraffic(traffic);
      },
      onServiceEnded: (abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined): void => {
        if (abnormal) controlLog.warn('Service ended unexpectedly');
        else controlLog.info('Service ended');
        coordinator()?.observeServiceEnded(abnormal, lastSnapshot);
      }
    }
  );
}

export function sessionCommands(client: ControlSessionClient): UiSessionClientLike {
  return {
    isConnected: (): boolean => client.connected,
    getConnectionStatus: (): ConnectionStatus => client.connectionStatus,
    getCurrentEpoch: (): string => client.currentEpoch,
    attach: (endpoint: string, revision: string): Promise<ServiceSnapshot | undefined> =>
      client.attach(endpoint, revision),
    verifyConnection: async (): Promise<ServiceSnapshot | undefined> => {
      try {
        return await client.verifyConnection();
      } catch (err) {
        controlLog.warn('Connection verification failed');
        throw err as Error;
      }
    },
    cancelConnectRetry: (): void => client.cancelConnectRetry(),
    connectWithRetry: async (endpoint: string, revision: string, deadlineMs: number): Promise<void> => {
      await client.connectWithRetry(endpoint, revision, deadlineMs);
    },
    subscribe: async (args): Promise<void> => {
      await client.subscribe(args);
    },
    start: (op: string, ref: string, policy: SessionPolicy): Promise<ServiceSnapshot> =>
      client.start(op, ref, policy),
    reload: (op: string, ref: string, policy: SessionPolicy, expectedOp?: string):
      Promise<ServiceSnapshot | 'rebuild' | 'unchanged'> => client.reload(op, ref, policy, expectedOp),
    stop: (endpoint: string, revision: string, expected?: SessionIdentity): Promise<StopResult> =>
      client.stop(endpoint, revision, expected),
    selectNode: (groupId: string, nodeId: string, expectedOp?: string): Promise<ServiceSnapshot> =>
      client.selectNode(groupId, nodeId, expectedOp),
    setMode: (mode: RoutingMode, expectedOp?: string): Promise<void> => client.setMode(mode, expectedOp)
  };
}

export function nodeCommands(client: ControlSessionClient): UiNodesClient {
  return {
    listGroups: (offset: number, limit: number) => client.listGroups(offset, limit),
    selectNode: async (groupId: string, nodeId: string, expectedOp?: string): Promise<void> => {
      await client.selectNode(groupId, nodeId, expectedOp);
    },
    probeNodes: (args: ProbeArgs): Promise<ProbePage> => client.probeNodes(args)
  };
}
