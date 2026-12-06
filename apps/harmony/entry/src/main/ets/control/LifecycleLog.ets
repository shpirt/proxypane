import { fileIo } from '@kit.CoreFileKit';
import { process } from '@kit.ArkTS';

const LIFECYCLE_UI_LOG_FILE = 'lifecycle-ui.log';
const LIFECYCLE_VPN_LOG_FILE = 'lifecycle-vpn.log';
const LEGACY_LIFECYCLE_LOG_FILE = 'lifecycle.log';
const MAX_LINES = 200;
const MAX_LINE_CHARS = 180;
const MAX_BYTES = 32768;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function pad3(n: number): string {
  if (n < 10) {
    return `00${n}`;
  }
  return n < 100 ? `0${n}` : `${n}`;
}

function pad4(n: number): string {
  if (n < 10) {
    return `000${n}`;
  }
  if (n < 100) {
    return `00${n}`;
  }
  return n < 1000 ? `0${n}` : `${n}`;
}

function formatTimestamp(): string {
  const d = new Date();
  return `${pad4(d.getFullYear())}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
}

function sanitizeEvent(event: string): string {
  return event.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_LINE_CHARS);
}

function roleLogFileName(role: 'ui' | 'vpn'): string {
  return role === 'ui' ? LIFECYCLE_UI_LOG_FILE : LIFECYCLE_VPN_LOG_FILE;
}

function logPath(filesDir: string | undefined, role: 'ui' | 'vpn'): string {
  if (filesDir === undefined || filesDir.length === 0) {
    return '';
  }
  return `${filesDir}/${roleLogFileName(role)}`;
}

/** Appends a single sanitized lifecycle line to the process-specific log under filesDir (persisted across process kills). */
export function appendLifecycleLog(filesDir: string | undefined, role: 'ui' | 'vpn', event: string): void {
  const path = logPath(filesDir, role);
  if (path.length === 0) {
    return;
  }
  const clean = sanitizeEvent(event);
  if (clean.length === 0) {
    return;
  }
  const line = `${formatTimestamp()} [${role} pid=${process.pid}] ${clean}\n`;
  let file: fileIo.File | undefined = undefined;
  try {
    file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.APPEND);
    fileIo.writeSync(file.fd, line);
  } catch (_err) {
    return;
  } finally {
    if (file !== undefined) {
      try {
        fileIo.closeSync(file);
      } catch (_closeErr) {
        // ignore close error
      }
    }
  }
  trimIfNeeded(path);
}

function trimIfNeeded(path: string): void {
  const tmpPath = `${path}.tmp.${process.pid}`;
  try {
    const stat = fileIo.statSync(path);
    if (stat.size <= MAX_BYTES) {
      return;
    }
    const content = fileIo.readTextSync(path);
    const lines = content.split('\n').filter((item: string): boolean => item.length > 0);
    const kept = lines.length > MAX_LINES ? lines.slice(lines.length - MAX_LINES) : lines;
    const text = kept.join('\n') + '\n';
    let out: fileIo.File | undefined = undefined;
    try {
      out = fileIo.openSync(tmpPath, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      fileIo.writeSync(out.fd, text);
    } finally {
      if (out !== undefined) {
        try {
          fileIo.closeSync(out);
        } catch (_closeErr) {
          // ignore
        }
      }
    }
    fileIo.renameSync(tmpPath, path);
  } catch (_err) {
    try {
      if (fileIo.accessSync(tmpPath)) {
        fileIo.unlinkSync(tmpPath);
      }
    } catch (_cleanupErr) {
      // ignore cleanup failure
    }
  }
}

function readLogLines(path: string): string[] {
  try {
    if (!fileIo.accessSync(path)) {
      return [];
    }
    const content = fileIo.readTextSync(path);
    return content.split('\n').filter((item: string): boolean => item.length > 0);
  } catch (_err) {
    return [];
  }
}

export function readLifecycleLog(filesDir: string | undefined): string {
  if (filesDir === undefined || filesDir.length === 0) {
    return '';
  }
  const files: string[] = [LIFECYCLE_UI_LOG_FILE, LIFECYCLE_VPN_LOG_FILE, LEGACY_LIFECYCLE_LOG_FILE];
  const allLines: string[] = [];
  for (const name of files) {
    const lines = readLogLines(`${filesDir}/${name}`);
    for (const line of lines) {
      allLines.push(line);
    }
  }
  allLines.sort((a: string, b: string): number => (a < b ? -1 : (a > b ? 1 : 0)));
  const kept = allLines.length > MAX_LINES ? allLines.slice(allLines.length - MAX_LINES) : allLines;
  return kept.join('\n');
}

function removeFileIfExists(path: string): void {
  try {
    if (fileIo.accessSync(path)) {
      fileIo.unlinkSync(path);
    }
  } catch (_err) {
    // ignore
  }
}

export function clearLifecycleLog(filesDir: string | undefined): void {
  if (filesDir === undefined || filesDir.length === 0) {
    return;
  }
  const files: string[] = [LIFECYCLE_UI_LOG_FILE, LIFECYCLE_VPN_LOG_FILE, LEGACY_LIFECYCLE_LOG_FILE];
  for (const name of files) {
    removeFileIfExists(`${filesDir}/${name}`);
  }
}
