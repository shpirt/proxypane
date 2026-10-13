/** Adds two finite numbers; throws for invalid arguments or a non-finite result. */
export const add: (left: number, right: number) => number;

/** Reports the actual compiled module mode: "native-only" or "go". */
export const getProbeMode: () => string;

/** Calls Go using two finite int32 integers; throws if disabled or invalid. */
export const goAdd: (left: number, right: number) => number;

/** Same-process read-only F_GETFD and fstat; never takes ownership or closes fd.
 * JSON version=2: fdFlags, fcntlErrno, statErrno, device/inode decimal strings,
 * character. Failed metadata has empty identities; only fcntlErrno=EBADF (9)
 * proves that this descriptor number was not open at that observation instant.
 */
export const inspectVpnFd: (fd: number) => string;

/** Snapshot counters are process/session observations; heap/GC are Go-runtime totals. */
export interface GoSessionSnapshot {
  sessionId: number;
  state: string;
  produced?: number;
  delivered?: number;
  dropped?: number;
  callbackErrors?: number;
  /** Actual napi_queue_full results, a subset of dropped events. */
  queueFull?: number;
  allocatedBytes?: number;
  heapAllocBytes?: number;
  numGC?: number;
  activeWorkers: number;
  totalAllocDeltaBytes?: number;
  callbackQueueReleased?: boolean;
  reverseCallbacks?: number;
  reverseErrors?: number;
}
export const goSessionStart: (callback: (sessionId: number, sequence: number, checksum: number) => void) => number;
export const goSessionStop: (sessionId: number) => Promise<string>;
export const goSessionSnapshot: () => string;

/** Bounded local UDP echo experiment; Extension retains the original TUN fd. */
/** Optional watchPort counts IPv4 TCP packets to that port on any address; they are never answered. */
export const tunEchoStart: (borrowedFd: number, marker: string, watchPort?: number) => number;
export const tunEchoSnapshot: (sessionId: number) => string;
/** JSON v1: packets, syn, sourcePorts (at most 8 distinct). */
export const tunEchoWatch: (sessionId: number) => string;
/** Cancels immediately, then joins/closes only the Native duplicate and wake fd asynchronously. */
export const tunEchoStop: (sessionId: number) => Promise<string>;
/** UI-process UDP fixture, exact marker to 192.0.2.1:39079, three-second bound. */
export const tunEchoSend: (marker: string) => Promise<string>;

/** Bounded IPv4 TCP probe. Native owns the unconnected socket; the descriptor is
 * only lent to same-process connection.protect(). Run connects only after
 * settlement as "protected" or "unprotected"; "rejected"/unsettled close unconnected. */
export const tcpProbePrepare: (address: string, port: number, marker: string) => number;
export const tcpProbeDescriptor: (probeId: number) => number;
export const tcpProbeSettle: (probeId: number, outcome: string) => void;
/** Experiment: binds the prepared socket before settlement: method device (SO_BINDTODEVICE), index
 * (SO_BINDTOIFINDEX) or address (bind to the interface's IPv4 address); returns "ok", "errno=<n>",
 * "no-interface", "no-address" or "unsupported". */
export const tcpProbeBind: (probeId: number, interfaceName: string, method: string) => string;
/** Experiment: one unprotected IPv4 UDP DNS query (mDNS when the address is multicast) from a socket bound
 * with method none|device|index|address. JSON v1: bind, sent, received, localPort, closed, error. */
export const udpBoundQuery: (address: string, port: number, name: string, interfaceName: string,
  method: string) => Promise<string>;
/** JSON v1: outcome, localPort, connectCalls, sendCalls, connected, echoed, closed, error. */
export const tcpProbeRun: (probeId: number) => Promise<string>;
/** A descriptor number not open at observation time (1000-4095), or -1. */
export const tcpProbeUnusedFd: () => number;

/** sing-box mode only. Starts one instance on a Native worker; the fd stays owned by the
 * Extension and sing-box closes only its duplicate. onProtect(requestId, fd) must call
 * connection.protect(fd) and then boxProtectSettled(requestId, 0 | errorCode); the dial
 * waits at most 5 seconds and fails on anything but 0. Result JSON: {version, started, error}. */
export const boxStart: (borrowedFd: number, config: string, workDir: string,
  onProtect: (requestId: number, fd: number) => void) => Promise<string>;
/** Result JSON: {version, closed, error}. Pending protect waits are released as failures first. */
export const boxStop: () => Promise<string>;
/** Returns false when the request already timed out or was released (late result ignored). */
export const boxProtectSettled: (requestId: number, code: number) => boolean;
/** JSON: state, Go-side protect/TUN metrics and Native bridge request counters. */
export const boxSnapshot: () => string;

/** Bounded (5 s) unprotected HTTP/1.1 GET; the VPN route decides the path. Result JSON v1:
 * connected, bytes, status (first line), ip (value of an "ip=" line if a plain address), closed, error. */
export const httpProbeGet: (address: string, port: number, host: string, path: string) => Promise<string>;
/** Counted HTTP download for throughput: JSON v1 {connected, status, bytes, firstByteMs, ms, closed, error}. */
export const httpProbeDownload: (address: string, port: number, host: string, path: string,
  maxBytes: number) => Promise<string>;

/** Bounded system resolution via getaddrinfo (IPv4; the platform resolver picks the server). JSON v1:
 * ok, addresses, first, gai (getaddrinfo code), ms, error. */
export const resolveName: (host: string) => Promise<string>;

/** Same-process read-only SO_PEERCRED of a connected local socket: JSON v1 {pid, uid, gid, errno}. */
export const peerCredentials: (fd: number) => string;

/** Test-only: JSON v1 {fds, threads} counted from /proc/self of the calling process; -1 if unreadable. */
export const processStats: () => string;

/** Test-only: SIGKILL the calling process; nothing after this runs. */
export const killSelf: () => void;
/** Test-only: shutdown(fd, SHUT_RDWR) on a borrowed socket; returns 0 or errno. Never closes. */
export const shutdownSocket: (fd: number) => number;

/** Native AF_UNIX control transport (one per process). The engine owns and closes every
 * descriptor; peers are checked against ownUid via SO_PEERCRED before any frame. Events:
 * accepted(client, peerPid, peerUid), frame(client, line), closed(client, reason),
 * rejected(peerPid, peerUid, reason). Frames are single lines of at most 2048 bytes. */
export const controlServerStart: (path: string, ownUid: number,
  onEvent: (kind: string, client: number, peerPid: number, peerUid: number, data: string) => void) => boolean;
/** Queues one frame; false if the client is gone, closing or over its output bound. */
export const controlServerSend: (client: number, frame: string) => boolean;
/** Closes the client after its queued output is flushed (at most 1 s). */
export const controlServerClose: (client: number, reason: string) => boolean;
/** Closes every connection and the endpoint, joins the worker; resolves with final stats JSON. */
export const controlServerStop: () => Promise<string>;
export const controlServerStats: () => string;
/** Test-only slow consumer: connect to path, send one line, never read; returns held count. */
export const stuckClientOpen: (path: string, line: string) => number;
/** Closes every stuck client; returns how many were closed. */
export const stuckClientClose: () => number;
/** Bounded (3 s) unprotected DNS-over-UDP A query; the VPN route decides the path. Result JSON v1:
 * sent, received, idMatch, rcode, answers, bytes, closed, error (header only). */
export const udpDnsQuery: (address: string, port: number, name: string) => Promise<string>;
