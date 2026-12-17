import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libproxypane.so';
import {
  ConnectionStatus, ControlSessionClient, CoreDescriptor, ProbeArgs, ProbePage, RoutingMode, ServiceSnapshot,
  SessionPolicy, StopResult, TrafficSnapshot, UiNodesClient, UiSessionClientLike, UiSessionCoordinator,
  unavailableCoreDescriptor
} from '@proxypane/contract';
import { buildCoreDescriptor } from '@proxypane/vpn';
import { LocalSocketTransport } from './LocalSocketTransport';

export function loadCoreDescriptor(): CoreDescriptor {
  try {
    return buildCoreDescriptor(bridge.coreInfo());
  } catch (_error) {
    return unavailableCoreDescriptor('bridge_error');
  }
}

function describe(snapshot: ServiceSnapshot | undefined): string {
  if (snapshot === undefined) {
    return 'no snapshot';
  }
  const reason = snapshot.reason.length > 0 ? ` reason=${snapshot.reason}` : '';
  return `${snapshot.phase} ${snapshot.session.state} error=${snapshot.session.error}${reason}`;
}

export function createControlClient(
  coordinator: () => UiSessionCoordinator | undefined,
  observeEpoch: () => void
): ControlSessionClient {
  return new ControlSessionClient(
    (): LocalSocketTransport => new LocalSocketTransport(),
    {
      onStatus: (status: ConnectionStatus, detail?: string): void => {
        hilog.info(0x0000, 'ProxyPaneUI', 'onStatus=%{public}s detail=%{public}s', status, detail ?? '');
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
        hilog.info(0x0000, 'ProxyPaneUI', 'onServiceEnded abnormal=%{public}s last=%{public}s',
          String(abnormal), describe(lastSnapshot));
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
      const startInfo = `verifyConnection start connected=${String(client.connected)} status=${client.connectionStatus}`;
      hilog.info(0x0000, 'ProxyPaneUI', '%{public}s', startInfo);
      try {
        const snap = await client.verifyConnection();
        const doneInfo = `verifyConnection done status=${client.connectionStatus} snap=${describe(snap)}`;
        hilog.info(0x0000, 'ProxyPaneUI', '%{public}s', doneInfo);
        return snap;
      } catch (err) {
        const rec = err as Record<string, Object>;
        const errCode = typeof rec['code'] === 'string' && rec['code'].length > 0 ? rec['code'] : 'verify_failed';
        hilog.error(0x0000, 'ProxyPaneUI', 'verifyConnection error code=%{public}s', errCode);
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
    reload: (op: string, ref: string, policy: SessionPolicy): Promise<ServiceSnapshot> =>
      client.reload(op, ref, policy),
    stop: (endpoint: string, revision: string): Promise<StopResult> =>
      client.stop(endpoint, revision),
    selectNode: (groupId: string, nodeId: string): Promise<ServiceSnapshot> =>
      client.selectNode(groupId, nodeId),
    setMode: (mode: RoutingMode): Promise<void> => client.setMode(mode)
  };
}

export function nodeCommands(client: ControlSessionClient): UiNodesClient {
  return {
    listGroups: (offset: number, limit: number) => client.listGroups(offset, limit),
    selectNode: async (groupId: string, nodeId: string): Promise<void> => {
      await client.selectNode(groupId, nodeId);
    },
    probeNodes: (args: ProbeArgs): Promise<ProbePage> => client.probeNodes(args)
  };
}
