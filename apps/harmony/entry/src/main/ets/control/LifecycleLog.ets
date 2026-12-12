import { fileIo } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  decodeProcessEvent, encodeProcessEvent, groupProcessEvents, ProcessEvent, ProcessEventKind, ProcessGroup, ProcessRole
} from '@proxypane/contract';

const LEGACY = ['lifecycle-ui.log', 'lifecycle-vpn.log', 'lifecycle.log'];
const SEGMENT_BYTES = 16384;
let sequence = 0;

function logFile(filesDir: string, role: ProcessRole): string {
  return filesDir + '/process-' + role + '.v1';
}

// Each process owns one append-only stream. Rotate by rename, never rewrite a stale read after a clear.
export function appendLifecycleLog(filesDir: string | undefined, role: ProcessRole, kind: ProcessEventKind,
  attempt: string = ''): void {
  try {
    if (!filesDir) {
      throw new Error('storage_unavailable');
    }
    const path = logFile(filesDir, role);
    const line = encodeProcessEvent({ time: Date.now(), sequence: ++sequence, role, attempt, kind });
    if (fileIo.accessSync(path) && fileIo.statSync(path).size >= SEGMENT_BYTES) {
      fileIo.renameSync(path, path + '.previous');
    }
    const file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.APPEND);
    try {
      if (fileIo.writeSync(file.fd, line) !== line.length) {
        throw new Error('short_write');
      }
    } finally {
      fileIo.closeSync(file);
    }
  } catch (_error) {
    // Do not let diagnostic storage failures interrupt session control or log the underlying path.
    hilog.warn(0x0000, 'ProxyPane', 'Unable to append process event');
  }
}

function files(filesDir: string): string[] {
  const ui = logFile(filesDir, 'ui');
  const vpn = logFile(filesDir, 'vpn');
  return [ui, ui + '.previous', vpn, vpn + '.previous', ...LEGACY.map((name: string): string => filesDir + '/' + name)];
}

export function readLifecycleLog(filesDir: string | undefined): ProcessGroup[] {
  if (!filesDir) {
    throw new Error('storage_unavailable');
  }
  const events: ProcessEvent[] = [];
  for (const path of files(filesDir)) {
    if (!fileIo.accessSync(path)) {
      continue;
    }
    const legacy = path.endsWith('.log');
    if (fileIo.statSync(path).size > (legacy ? 65536 : SEGMENT_BYTES + 320)) {
      throw new Error('invalid_history_size');
    }
    for (const line of fileIo.readTextSync(path).split('\n')) {
      if (!line) {
        continue;
      }
      const event = decodeProcessEvent(line, legacy);
      if (event !== undefined) {
        events.push(event);
      } else if (!legacy) {
        throw new Error('invalid_history_record');
      }
    }
  }
  return groupProcessEvents(events);
}

export function clearLifecycleLog(filesDir: string | undefined): void {
  if (!filesDir) {
    throw new Error('storage_unavailable');
  }
  for (const path of files(filesDir)) {
    if (fileIo.accessSync(path)) {
      fileIo.unlinkSync(path);
    }
  }
}
