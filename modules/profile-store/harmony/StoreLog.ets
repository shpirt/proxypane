import { hilog } from '@kit.PerformanceAnalysisKit';

// The storage HAR has no dependency on the VPN or entry modules. Only these
// four fixed messages may be published, so the per-process map is bounded.
type StoreWarning = 'Failed to close temporary file after write failure' |
  'Failed to remove temporary file after atomic write failure' |
  'Failed to abort keystore session' |
  'Could not verify key availability after keystore failure';

const DOMAIN = 0xD403;
const TAG = 'PPProfile';
const WINDOW_MS = 5000;
const lastWarning = new Map<StoreWarning, number>();

export function warnStore(event: StoreWarning): void {
  try {
    if (!hilog.isLoggable(DOMAIN, TAG, hilog.LogLevel.WARN)) return;
    const now = Date.now();
    const last = lastWarning.get(event);
    if (last !== undefined && now >= last && now - last < WINDOW_MS) return;
    lastWarning.set(event, now);
    hilog.warn(DOMAIN, TAG, '%{public}s', event);
  } catch (_error) {
    // Never interrupt cleanup or replace the original storage error.
  }
}
