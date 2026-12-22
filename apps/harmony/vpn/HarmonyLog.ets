import { hilog } from '@kit.PerformanceAnalysisKit';

// Messages are public. Use fixed events only, with an optional numeric platform code or count.
// Do not pass exceptions, kernel text, profile data or IPC payloads (docs/logging.md).
const WINDOW_MS = 5000;
const MAX_KEYS = 32;

class RepeatWindow {
  start: number;
  skipped: number = 0;

  constructor(start: number) {
    this.start = start;
  }
}

class LogChannel {
  private readonly domain: number;
  private readonly tag: string;
  private readonly repeats: Map<string, RepeatWindow> = new Map();

  constructor(domain: number, tag: string) {
    this.domain = domain;
    this.tag = tag;
  }

  info(event: string, value?: number): void {
    this.write(hilog.LogLevel.INFO, event, value);
  }

  warn(event: string, code?: number): void {
    this.write(hilog.LogLevel.WARN, event, code);
  }

  error(event: string, code?: number): void {
    this.write(hilog.LogLevel.ERROR, event, code);
  }

  private write(level: hilog.LogLevel, event: string, value?: number): void {
    try {
      if (!hilog.isLoggable(this.domain, this.tag, level)) return;
      let message = event;
      if (value !== undefined && Number.isSafeInteger(value)) message += ' value=' + value;
      if (level >= hilog.LogLevel.WARN) {
        const skipped = this.suppress(level + '/' + event, Date.now());
        if (skipped < 0) return;
        if (skipped > 0) message += ' suppressed=' + skipped;
      }
      if (level === hilog.LogLevel.ERROR) {
        hilog.error(this.domain, this.tag, '%{public}s', message);
      } else if (level === hilog.LogLevel.WARN) {
        hilog.warn(this.domain, this.tag, '%{public}s', message);
      } else {
        hilog.info(this.domain, this.tag, '%{public}s', message);
      }
    } catch (_error) {
      // A failed diagnostic must not interrupt startup, control traffic or teardown.
    }
  }

  // No timers or background writers. Report suppressed repeats on the next occurrence.
  private suppress(key: string, now: number): number {
    const previous = this.repeats.get(key);
    if (previous !== undefined && now >= previous.start && now - previous.start < WINDOW_MS) {
      previous.skipped++;
      return -1;
    }
    if (previous === undefined && this.repeats.size >= MAX_KEYS) this.repeats.clear();
    this.repeats.set(key, new RepeatWindow(now));
    return previous?.skipped ?? 0;
  }
}

export const appLog = new LogChannel(0xD401, 'PPApp');
export const controlLog = new LogChannel(0xD402, 'PPControl');
export const profileLog = new LogChannel(0xD403, 'PPProfile');
export const vpnLog = new LogChannel(0xD404, 'PPVpn');
