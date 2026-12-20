// ProxyPane native bridge (native/bridge). Inputs are validated natively; outputs are bounded JSON.

/** Confirm the packaged adapter for this process without loading it. */
export const bindCore: (coreId: string, familyId: string, abi: string) => boolean;

/** JSON v1: { version, coreId, familyId, abi, linked, bound, loadState }. linked allows first use. loadState reports idle/loading/ready/failed. */
export const coreHandoff: (dir: string, action: string, ui: string, operation: string) => string;
export const ensureBoundCore: () => boolean;
export const coreInfo: () => string;
export const tunnelState: () => string;

/** Starts the AF_UNIX control server (ADR 0007); events: accepted | frame | closed | rejected. */
export const controlServerStart: (path: string, ownUid: number,
  onEvent: (kind: string, client: number, peerPid: number, peerUid: number, data: string) => void) => boolean;
export const controlServerSend: (client: number, frame: string) => boolean;
export const controlServerClose: (client: number, reason: string) => boolean;
export const controlServerStop: () => Promise<string>;
export const controlServerStats: () => string;

/** The process's single core session (native/bridge/session); an Extension process hosts at most one.
 * Native session errors use the same stable code in Error.code and Error.message.
 * sessionStart throws for invalid input or when the process is latched (code process_session_used or
 * process_environment_exited); its promise settles after the core start returned. onProtect receives a
 * bridge-owned socket duplicate that stays open until sessionSettle reports the platform outcome. */
export const sessionStart: (tunFd: number, config: string, workDir: string,
  onProtect: (id: number, fd: number) => void) => Promise<void>;
/** Refuses new and queued protection and wakes core threads waiting for it; idempotent. */
export const sessionCancel: () => void;
/** Closes protection, then the core; uncertain core cleanup keeps rejecting until the process ends. */
export const sessionStop: () => Promise<void>;
/** After sessionStop: waits for protection workers, unsettled duplicates and the dispatcher finalizer. */
export const sessionDrain: () => Promise<void>;
/** Reports the settled platform protect call; false if the dial had already ended. */
export const sessionSettle: (id: number, protectedOk: boolean) => boolean;
/** Bounded diagnostics JSON v1: phase, latch, dispatcher state, protection counters, environment exits, error code. */
export const sessionSnapshot: () => string;
/** Pulls unredacted core log entries after `afterSeq` (up to `limit` in 1..64) as JSON v1. */
export const sessionLogs: (afterSeq: number, limit: number) => string;
/** Lists runtime outbound groups with pagination as JSON v1. */
export const sessionGroups: (offset: number, limit: number) => Promise<string>;
/** Selects a member outbound inside a selector group. */
export const sessionSelectNode: (groupId: string, nodeId: string) => Promise<void>;
/** Probes one or more outbounds over protected sockets as JSON v1. */
export const sessionProbe: (requestJson: string) => Promise<string>;
export const sessionConnections: (requestJson: string) => Promise<string>;
/** Validates a derived core config offline without starting TUN or network sockets. */
export const checkConfig: (config: string, workDir: string) => Promise<void>;
/** Reads current in-memory clash_mode and available modes as JSON v1. */
export const sessionGetMode: () => Promise<string>;
/** Switches in-memory clash_mode without restarting the Extension process. */
export const sessionSetMode: (mode: string) => Promise<void>;
/** Resets core network connections and DNS/transport pools after interface changes. */
export const sessionResetNetwork: () => Promise<void>;
/** Updates the physical network DNS server IP list for type="local" DNS transport. */
export const sessionSetLocalDns: (serversJson: string) => Promise<void>;
/** Atomically validates config and reloads the core on the same TUN fd within the running session. */
export const sessionReload: (tunFd: number, config: string, workDir: string) => Promise<void>;
/** Closes idle connections and notifies the core pause manager on device screen off. */
export const sessionPause: () => Promise<void>;
/** Notifies the core pause manager on device screen on. */
export const sessionWake: () => Promise<void>;
