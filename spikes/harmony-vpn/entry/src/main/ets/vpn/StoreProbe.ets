// M2-003 device check (ADR 0009): the UI process seals a synthetic profile (no credentials) and
// writes a request file; the VPN Extension reads that revision when it is created and logs the
// result under hilog tag VpnStore. Store sources are copied in by build_probe.py.
import { common } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { formatProfileRef, NewProfile, parseProfileRef, StoreError, ValidationResult } from '../generated/profile-store/Index';
import { deleteKeyForTest, hasKeyForTest, openProfileReader, openProfileStoreAt } from '../generated/profile-store/harmony/HarmonyStore';

const REQUEST = 'store-probe.json';

class StoreRequest {
  ref: string = '';
  bytes: number = 0;
  fnv: number = 0;
}

function fnv(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function failure(error: Error): string {
  return error instanceof StoreError ? `code=${(error as StoreError).code} ${error.message}` : `error=${error.message}`;
}

function writeText(path: string, text: string): void {
  const file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY);
  try {
    fileIo.writeSync(file.fd, text);
  } finally {
    fileIo.closeSync(file);
  }
}

function readRequest(directory: string): StoreRequest | undefined {
  const path = `${directory}/${REQUEST}`;
  return fileIo.accessSync(path) ? JSON.parse(fileIo.readTextSync(path)) as StoreRequest : undefined;
}

export async function storeSeal(directory: string, bytes: number): Promise<string> {
  const store = openProfileStoreAt(`${directory}/profile-store`);
  let pad = 'm2-003-synthetic-profile;';
  while (pad.length < bytes) {
    pad += pad;
  }
  const input = new NewProfile();
  input.name = 'Store probe';
  input.family = 'sing-box';
  input.dialect = 'sing-box-json';
  input.body = `{"probe":"${pad.substring(0, bytes)}"}`;
  const started = Date.now();
  const meta = await store.create(input, async (): Promise<ValidationResult> => {
    const result = new ValidationResult();
    result.ok = true;
    return result;
  });
  const sealMs = Date.now() - started;
  const request = new StoreRequest();
  request.ref = formatProfileRef(meta.id, 1);
  request.bytes = input.body.length;
  request.fnv = fnv(input.body);
  writeText(`${directory}/${REQUEST}`, JSON.stringify(request));
  const readStarted = Date.now();
  const back = await store.readBody(request.ref);
  return `sealed ref=${request.ref} bytes=${request.bytes} sealMs=${sealMs} uiOpenMs=${Date.now() - readStarted} ` +
    `uiMatch=${fnv(back) === request.fnv}`;
}

export async function storeDropKey(): Promise<string> {
  await deleteKeyForTest();
  return 'key-encryption key deleted';
}

export async function storeKeyStatus(directory: string): Promise<string> {
  return `key=${await hasKeyForTest()} storeDir=${fileIo.accessSync(`${directory}/profile-store`)} ` +
    `request=${fileIo.accessSync(`${directory}/${REQUEST}`)}`;
}

export function storeTamper(directory: string): string {
  const request = readRequest(directory);
  if (request === undefined) {
    return 'no request';
  }
  const parsed = parseProfileRef(request.ref);
  const path = `${directory}/profile-store/profiles/${parsed.id}/r${parsed.rev}.body`;
  const file = fileIo.openSync(path, fileIo.OpenMode.READ_WRITE);
  try {
    const size = fileIo.statSync(file.fd).size;
    const last = new ArrayBuffer(1);
    fileIo.readSync(file.fd, last, { offset: size - 1, length: 1 });
    const view = new Uint8Array(last);
    view[0] = view[0] ^ 1;
    fileIo.writeSync(file.fd, last, { offset: size - 1, length: 1 });
  } finally {
    fileIo.closeSync(file);
  }
  return `flipped last byte of ${parsed.id}:r${parsed.rev}`;
}

// Extension side: open the requested revision through the read-only store entry.
export async function storeExtensionOpen(context: common.Context): Promise<void> {
  const request = readRequest(context.filesDir);
  if (request === undefined) {
    return;
  }
  const started = Date.now();
  try {
    const body = await openProfileReader(context).readBody(request.ref);
    hilog.error(0x0000, 'VpnStore', 'extension open ok ref=%{public}s bytes=%{public}d match=%{public}s ms=%{public}d',
      request.ref, body.length, `${fnv(body) === request.fnv && body.length === request.bytes}`, Date.now() - started);
  } catch (error) {
    hilog.error(0x0000, 'VpnStore', 'extension open failed ref=%{public}s %{public}s ms=%{public}d', request.ref,
      failure(error as Error), Date.now() - started);
  }
}
