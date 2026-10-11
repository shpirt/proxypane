// ProxyPane native bridge (native/bridge). Inputs are validated natively; outputs are bounded JSON.

/** JSON v1: { version, coreId, familyId, abi, linked } for the core compiled into this package. */
export const coreInfo: () => string;

/** Starts the AF_UNIX control server (ADR 0007); events: accepted | frame | closed | rejected. */
export const controlServerStart: (path: string, ownUid: number,
  onEvent: (kind: string, client: number, peerPid: number, peerUid: number, data: string) => void) => boolean;
export const controlServerSend: (client: number, frame: string) => boolean;
export const controlServerClose: (client: number, reason: string) => boolean;
export const controlServerStop: () => Promise<string>;
export const controlServerStats: () => string;
