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
export const tunEchoStart: (borrowedFd: number, marker: string) => number;
export const tunEchoSnapshot: (sessionId: number) => string;
/** Cancels immediately, then joins/closes only the Native duplicate and wake fd asynchronously. */
export const tunEchoStop: (sessionId: number) => Promise<string>;
/** UI-process UDP fixture, exact marker to 192.0.2.1:39079, three-second bound. */
export const tunEchoSend: (marker: string) => Promise<string>;
