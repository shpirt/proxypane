import { fileIo } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  decodeProcessEvent, encodeProcessEvent, groupProcessEvents, historyLink, ProcessEvent, ProcessEventKind, ProcessGroup, ProcessRole
} from '@proxypane/contract';

const LEGACY = ['lifecycle-ui.log', 'lifecycle-vpn.log', 'lifecycle.log'];
const SEGMENT_BYTES = 16384;
let sequence = 0;

function logFile(filesDir: string, role: ProcessRole): string {
  return filesDir + '/process-' + role + '.v2';
}

// Each process owns one append-only stream. Rotate by rename, never rewrite a stale read after a clear.
export function appendLifecycleLog(filesDir: string | undefined, role: ProcessRole, kind: ProcessEventKind,
  attempt: string = '', epoch: string = ''): void {
  try {
    if (!filesDir) {
      throw new Error('storage_unavailable');
    }
    const path = logFile(filesDir, role);
    const line = encodeProcessEvent({ time: Date.now(), sequence: ++sequence, role, attempt, kind, link: historyLink(epoch) });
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
  const oldUi = filesDir + '/process-ui.v1';
  const oldVpn = filesDir + '/process-vpn.v1';
  return [ui, ui + '.previous', vpn, vpn + '.previous', oldUi, oldUi + '.previous',
    oldVpn, oldVpn + '.previous', ...LEGACY.map((name: string): string => filesDir + '/' + name)];
}

export function readLifecycleLog(filesDir: string | undefined): ProcessGroup[] {
  if (!filesDir) {
    throw new Error('storage_unavailable');
  }
  const events: ProcessEvent[] = [];
  let skipped = false;
  for (const path of files(filesDir)) {
    if (!fileIo.accessSync(path)) {
      continue;
    }
    const legacy = path.endsWith('.log');
    if (fileIo.statSync(path).size > (legacy ? 65536 : SEGMENT_BYTES + 320)) {
      skipped = true;
      continue;
    }
    for (const line of fileIo.readTextSync(path).split('\n')) {
      if (!line) {
        continue;
      }
      const event = decodeProcessEvent(line, legacy);
      if (event !== undefined) {
        events.push(event);
      } else if (!legacy) {
        skipped = true;
      }
    }
  }
  if (skipped) {
    events.push({ time: Date.now(), sequence: 0, role: 'ui', attempt: '', kind: 'history_gap' });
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
