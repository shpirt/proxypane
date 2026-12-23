import { StoreError, StoreFiles, TextCodec } from './Ports';
import { SecretBox } from './SecretBox';

// Profile repository (ADR 0009). Only the UI process writes; the VPN Extension reads immutable
// revisions through ProfileReader. Layout below the store root:
//   index.json                      metadata only (format 1), replaced atomically
//   profiles/<id>/r<rev>.body       body revision
//   profiles/<id>/u<rev>.url        subscription URL (legacy: url)
//   cores/<coreId>/<id>/            core working directory (plaintext cache, deleted with the profile)

export const MAX_BODY_BYTES = 8 * 1024 * 1024;
export const MAX_URL_LENGTH = 4096;
export const MAX_NAME_LENGTH = 64;
// A sealed body adds a header (at most 1 KiB) and the tag to the plaintext.
const MAX_SEALED_BYTES = MAX_BODY_BYTES + 2048;
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_URL_SEALED_BYTES = MAX_URL_LENGTH * 4 + 2048;
const INDEX = 'index.json';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REF = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):r([1-9][0-9]{0,8})$/;
const CORE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const DIALECT = /^[a-z0-9][a-z0-9.-]{0,31}$/;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

export type ProfileSource = 'file' | 'subscription';
// 'url_unreadable': the body is usable but the stored subscription URL cannot be read; re-enter it.
export type ProfileStatus = 'ok' | 'unreadable' | 'url_unreadable';
export type ProfileAppScope = 'all' | 'only' | 'except';

export class SubscriptionQuota {
  upload: number = 0;
  download: number = 0;
  total: number = 0;
  expire: number = 0;
}

export interface ProfileFormat {
  family: string;
  dialect: string;
}

export function matchesProfileFormat(meta: ProfileMeta, format: ProfileFormat): boolean {
  return meta.family === format.family && meta.dialect === format.dialect;
}

function requireFormat(meta: ProfileMeta, format: ProfileFormat): void {
  if (!matchesProfileFormat(meta, format)) {
    throw new StoreError('incompatible_profile', 'profile format is not supported');
  }
}

export interface ProfileSummaryPatch {
  quota?: SubscriptionQuota | null;
  nodeCount?: number;
  appScope?: ProfileAppScope;
  appCount?: number;
  skippedNotesCount?: number;
}

export interface ProfileEditChanges {
  name?: string;
  subscriptionUrl?: string;
}

export class RevisionInfo {
  rev: number = 0;
  savedAt: number = 0;
  bytes: number = 0;
}

// Metadata only: safe for UI, logs and events.
export class ProfileMeta {
  id: string = '';
  name: string = '';
  source: ProfileSource = 'file';
  family: string = '';
  dialect: string = '';
  host: string = '';
  current: RevisionInfo | null = null;
  // Legacy indexes may contain this field. It is never published or persisted again.
  previous?: RevisionInfo | null;
  nextRev: number = 0;
  status: ProfileStatus = 'ok';
  updatedAt: number = 0;
  quota: SubscriptionQuota | null = null;
  nodeCount: number = 0;
  appScope: ProfileAppScope = 'all';
  appCount: number = 0;
  skippedNotesCount: number = 0;
  lastRefreshErrorCode: string = '';
  lastRefreshFailedAt: number = 0;
  urlRev: number = 0;
}

class StoreIndex {
  format: number = 1;
  selected: string = '';
  profiles: ProfileMeta[] = [];
}

export class ValidationResult {
  ok: boolean = false;
  // Diagnostic code only; validators must not echo secret content.
  code: string = '';
}

// Called with the plaintext and the candidate's reference before it can become current.
export type Validator = (body: string, ref: string) => Promise<ValidationResult>;

export class NewProfile implements ProfileSummaryPatch {
  name: string = '';
  source: ProfileSource = 'file';
  family: string = '';
  dialect: string = '';
  body: string = '';
  subscriptionUrl: string = '';
  quota?: SubscriptionQuota | null;
  nodeCount?: number;
  appScope?: ProfileAppScope;
  appCount?: number;
  skippedNotesCount?: number;
}

export function formatProfileRef(id: string, revision: number): string {
  return `${id}:r${revision}`;
}

export class ParsedRef {
  id: string = '';
  rev: number = 0;
}

// Accepts only refs this store can produce; anything else (paths, other separators) is rejected.
export function parseProfileRef(ref: string): ParsedRef {
  const match = REF.exec(ref);
  if (match === null) {
    throw new StoreError('invalid_argument', 'profile reference has an invalid format');
  }
  const parsed = new ParsedRef();
  parsed.id = match[1];
  parsed.rev = Number(match[2]);
  return parsed;
}

// Host of an https URL, lower case, without user information or port; rejects everything else.
export function subscriptionHost(url: string): string {
  // A backslash counts as a path separator in WHATWG URL parsing, so the displayed host could differ.
  if (url.length === 0 || url.length > MAX_URL_LENGTH || /[\s\u0000-\u001f\u007f\\]/.test(url)) {
    throw new StoreError('invalid_argument', 'subscription URL is empty, too long or has control characters');
  }
  const match = /^https:\/\/([^/?#]+)/i.exec(url);
  if (match === null) {
    throw new StoreError('invalid_argument', 'subscription URL must use https');
  }
  let authority = match[1];
  const at = authority.lastIndexOf('@');
  if (at >= 0) {
    authority = authority.substring(at + 1);
  }
  let host = '';
  let portStr = '';
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 0) {
      throw new StoreError('invalid_argument', 'subscription URL has an invalid host');
    }
    host = authority.substring(0, close + 1);
    const rest = authority.substring(close + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(':')) {
        throw new StoreError('invalid_argument', 'subscription URL has an invalid host');
      }
      portStr = rest.substring(1);
      if (portStr.length === 0) {
        throw new StoreError('invalid_argument', 'subscription URL has an invalid port');
      }
    }
  } else {
    const colon = authority.indexOf(':');
    if (colon >= 0) {
      host = authority.substring(0, colon);
      portStr = authority.substring(colon + 1);
      if (portStr.length === 0) {
        throw new StoreError('invalid_argument', 'subscription URL has an invalid port');
      }
    } else {
      host = authority;
    }
  }
  if (portStr.length > 0) {
    if (!/^[0-9]{1,5}$/.test(portStr)) {
      throw new StoreError('invalid_argument', 'subscription URL has an invalid port');
    }
    const port = Number(portStr);
    if (port < 1 || port > 65535) {
      throw new StoreError('invalid_argument', 'subscription URL has an invalid port');
    }
  }
  if (!/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)$/i.test(host) || host === '[]') {
    throw new StoreError('invalid_argument', 'subscription URL has an invalid host');
  }
  return host.toLowerCase();
}

function bodyPath(id: string, revision: number): string {
  return `profiles/${id}/r${revision}.body`;
}

function urlPath(id: string, urlRev: number): string {
  return urlRev === 0 ? `profiles/${id}/url` : `profiles/${id}/u${urlRev}.url`;
}

export function coreDirectory(coreId: string, id: string): string {
  if (!CORE_ID.test(coreId) || !ID.test(id)) {
    throw new StoreError('invalid_argument', 'invalid core or profile id');
  }
  return `cores/${coreId}/${id}`;
}

// Read-only access for the VPN Extension: one revision, with legacy decryption when needed.
export class ProfileReader {
  protected readonly files: StoreFiles;
  protected readonly box: SecretBox;
  protected readonly text: TextCodec;

  constructor(files: StoreFiles, box: SecretBox, text: TextCodec) {
    this.files = files;
    this.box = box;
    this.text = text;
  }

  protected async load(): Promise<StoreIndex> {
    const data = await this.files.read(INDEX, MAX_INDEX_BYTES);
    return data === undefined ? new StoreIndex() : parseIndex(this.text.decode(data));
  }

  async readBody(ref: string, format?: ProfileFormat): Promise<string> {
    const parsed = parseProfileRef(ref);
    // Execution checks the profile identity, never the UI selection. Retained revisions
    // stay readable while a newer revision is selected. Raw storage reads need no index.
    if (format !== undefined) {
      const meta = find(await this.load(), parsed.id);
      requireFormat(meta, format);
      if (meta.current === null || parsed.rev > meta.current.rev) {
        throw new StoreError('not_found', 'revision has not been committed');
      }
    }
    const data = await this.files.read(bodyPath(parsed.id, parsed.rev), MAX_SEALED_BYTES);
    if (data === undefined) {
      throw new StoreError('not_found', 'profile revision does not exist');
    }
    return this.text.decode(await this.box.open('body', parsed.id, parsed.rev, data));
  }
}

export function refreshCode(value: string): string {
  if (value.startsWith('too_large:')) return 'too_large';
  return value.trim().replace(/[^a-z0-9_:.-]/gi, '_').slice(0, 64) || 'refresh_failed';
}

export class ProfileStore extends ProfileReader {
  private readonly clock: () => number;
  private readonly random: (length: number) => Uint8Array;
  private queue: Promise<void> = Promise.resolve();
  private cleanupErrors: number = 0;

  constructor(files: StoreFiles, box: SecretBox, text: TextCodec, clock: () => number,
    random: (length: number) => Uint8Array) {
    super(files, box, text);
    this.clock = clock;
    this.random = random;
  }

  pendingCleanupCount(): number {
    return this.cleanupErrors;
  }

  private async bestEffortRemove(path: string): Promise<void> {
    try {
      await this.files.remove(path);
    } catch (_error) {
      this.cleanupErrors++;
    }
  }

  private async bestEffortRemoveTree(path: string): Promise<void> {
    try {
      await this.files.removeTree(path);
    } catch (_error) {
      this.cleanupErrors++;
    }
  }

  list(urls?: Map<string, string>): Promise<ProfileMeta[]> {
    return this.exclusive(async (): Promise<ProfileMeta[]> => {
      const index = await this.load();
      // Only the configuration UI requests links. Keep them out of ProfileMeta and index.json.
      if (urls !== undefined) {
        urls.clear();
        for (const item of index.profiles) {
          if (item.source !== 'subscription') continue;
          try {
            urls.set(item.id, await this.openUrl(item.id, item.urlRev));
            if (item.status === 'url_unreadable') item.status = 'ok';
          } catch (error) {
            // A platform I/O error affects only this preview. An absent link displays a
            // read error in details and the next catalog read retries it.
            if (!(error instanceof StoreError)) continue;
            const code = (error as StoreError).code;
            if (code !== 'key_unavailable' && code !== 'integrity' && code !== 'not_found' &&
              code !== 'too_large' && code !== 'keystore_error') throw error as Error;
            // A failed URL read must not prevent loading the saved body. Retry next catalog read.
            if (code !== 'keystore_error' && item.status === 'ok') item.status = 'url_unreadable';
          }
        }
      }
      return index.profiles.map((profile: ProfileMeta) => copyMeta(profile));
    });
  }

  selected(format?: ProfileFormat): Promise<string> {
    return this.exclusive(async (): Promise<string> => {
      const index = await this.load();
      if (format !== undefined && index.selected.length > 0 && !matchesProfileFormat(find(index, index.selected), format)) {
        return '';
      }
      return index.selected;
    });
  }

  // Writes and validates the first revision; nothing becomes visible unless validation passes.
  create(input: NewProfile, validate: Validator, selectAfter: boolean = false): Promise<ProfileMeta> {
    return this.exclusive(async (): Promise<ProfileMeta> => {
      const name = checkName(input.name);
      if (input.source !== 'file' && input.source !== 'subscription') {
        throw new StoreError('invalid_argument', 'profile source must be file or subscription');
      }
      if (!DIALECT.test(input.family) || !DIALECT.test(input.dialect)) {
        throw new StoreError('invalid_argument', 'core family and dialect must be short lower-case identifiers');
      }
      const host = input.source === 'subscription' ? subscriptionHost(input.subscriptionUrl) : '';
      if (input.source !== 'subscription' && input.subscriptionUrl.length > 0) {
        throw new StoreError('invalid_argument', 'only subscription profiles carry a URL');
      }
      const index = await this.load();
      const id = this.newId();
      const revision = await this.writeCandidate(id, 1, input.body, validate);
      try {
        const initialUrlRev = host.length > 0 ? 1 : 0;
        if (host.length > 0) {
          await this.writeUrl(id, initialUrlRev, input.subscriptionUrl);
        }
        const meta = new ProfileMeta();
        meta.id = id;
        meta.name = name;
        meta.source = input.source;
        meta.family = input.family;
        meta.dialect = input.dialect;
        meta.host = host;
        meta.urlRev = initialUrlRev;
        meta.current = revision;
        meta.nextRev = 2;
        meta.updatedAt = revision.savedAt;
        applySummaryPatch(meta, {
          quota: input.quota,
          nodeCount: input.nodeCount,
          appScope: input.appScope,
          appCount: input.appCount,
          skippedNotesCount: input.skippedNotesCount
        });
        index.profiles.push(meta);
        if (selectAfter) {
          index.selected = id;
        }
        await this.save(index);
        return copyMeta(meta);
      } catch (error) {
        await this.bestEffortRemoveTree(`profiles/${id}`);
        throw error as Error;
      }
    });
  }

  // A failed candidate is removed and the current revision stays (P01).
  update(id: string, body: string, validate: Validator, summary?: ProfileSummaryPatch,
    expected?: ProfileMeta, inUse: () => boolean = () => false): Promise<ProfileMeta> {
    return this.exclusive(async (): Promise<ProfileMeta> => {
      const index = await this.load();
      const meta = find(index, id, expected);
      const next = meta.nextRev;
      const revision = await this.writeCandidate(id, next, body, validate);
      const dropped = meta.current;
      try {
        meta.current = revision;
        meta.nextRev = next + 1;
        meta.status = meta.source === 'subscription' && !(await this.urlReadable(id, meta.urlRev)) ? 'url_unreadable' : 'ok';
        meta.updatedAt = revision.savedAt;
        meta.lastRefreshErrorCode = '';
        meta.lastRefreshFailedAt = 0;
        applySummaryPatch(meta, summary);
        await this.save(index);
      } catch (error) {
        await this.bestEffortRemove(bodyPath(id, next));
        throw error as Error;
      }
      if (dropped !== null && !inUse()) {
        await this.bestEffortRemove(bodyPath(id, dropped.rev));
      }
      return copyMeta(meta);
    });
  }

  // Updates metadata (e.g. quota, nodeCount, updatedAt) when candidate body matches the current revision.
  touchMetadata(id: string, summary?: ProfileSummaryPatch, expected?: ProfileMeta): Promise<ProfileMeta> {
    return this.exclusive(async (): Promise<ProfileMeta> => {
      const index = await this.load();
      const meta = find(index, id, expected);
      meta.status = meta.source === 'subscription' && !(await this.urlReadable(id, meta.urlRev)) ? 'url_unreadable' : 'ok';
      meta.updatedAt = this.clock();
      meta.lastRefreshErrorCode = '';
      meta.lastRefreshFailedAt = 0;
      applySummaryPatch(meta, summary);
      await this.save(index);
      return copyMeta(meta);
    });
  }

  rename(id: string, name: string): Promise<ProfileMeta> {
    return this.exclusive(async (): Promise<ProfileMeta> => {
      const cleanName = checkName(name);
      const index = await this.load();
      const meta = find(index, id);
      meta.name = cleanName;
      // updatedAt is the last successful import or refresh, not a label edit.
      await this.save(index);
      return copyMeta(meta);
    });
  }

  recordRefreshFailure(id: string, errorCode: string, expected?: ProfileMeta): Promise<ProfileMeta> {
    return this.exclusive(async (): Promise<ProfileMeta> => {
      const index = await this.load();
      const meta = find(index, id, expected);
      const safeCode = refreshCode(errorCode);
      meta.lastRefreshErrorCode = safeCode;
      meta.lastRefreshFailedAt = this.clock();
      await this.save(index);
      return copyMeta(meta);
    });
  }

  setSubscriptionUrl(id: string, url: string): Promise<ProfileMeta> {
    return this.edit(id, { subscriptionUrl: url });
  }

  private async writeUrl(id: string, rev: number, url: string): Promise<void> {
    const path = urlPath(id, rev);
    await this.files.writeAtomic(path, this.box.plain('url', id, rev, this.text.encode(url)));
    try {
      if (await this.openUrl(id, rev) !== url) {
        throw new StoreError('integrity', 'stored URL differs from candidate');
      }
    } catch (error) {
      await this.bestEffortRemove(path);
      throw error as Error;
    }
  }

  // Atomically updates profile name and/or subscription URL in a single index commit.
  edit(id: string, changes: ProfileEditChanges): Promise<ProfileMeta> {
    return this.exclusive(async (): Promise<ProfileMeta> => {
      const cleanName = changes.name !== undefined ? checkName(changes.name) : undefined;
      const index = await this.load();
      const meta = find(index, id);
      let nextUrl = changes.subscriptionUrl;
      let host = '';
      if (nextUrl !== undefined) {
        if (meta.source !== 'subscription') {
          throw new StoreError('invalid_argument', 'profile has no subscription URL');
        }
        host = subscriptionHost(nextUrl);
        try {
          if (await this.openUrl(id, meta.urlRev) === nextUrl) nextUrl = undefined;
        } catch (error) {
          if (!(error instanceof StoreError)) throw error as Error;
          const code = (error as StoreError).code;
          if (code !== 'key_unavailable' && code !== 'integrity' && code !== 'not_found' &&
            code !== 'too_large') throw error as Error;
          // Explicit replacement can repair a permanently unreadable URL.
        }
      }
      const oldUrlRev = meta.urlRev;
      let nextPath: string | undefined = undefined;
      if (nextUrl !== undefined) {
        const nextUrlRev = oldUrlRev + 1;
        nextPath = urlPath(id, nextUrlRev);
        await this.writeUrl(id, nextUrlRev, nextUrl);
        meta.urlRev = nextUrlRev;
        meta.host = host;
        meta.lastRefreshErrorCode = '';
        meta.lastRefreshFailedAt = 0;
        if (meta.status === 'url_unreadable') {
          meta.status = 'ok';
        }
      }
      if (cleanName !== undefined) {
        meta.name = cleanName;
      }
      try {
        await this.save(index);
      } catch (error) {
        if (nextPath !== undefined) {
          await this.bestEffortRemove(nextPath);
        }
        throw error as Error;
      }
      if (nextPath !== undefined) {
        await this.bestEffortRemove(urlPath(id, oldUrlRev));
      }
      return copyMeta(meta);
    });
  }

  private async urlReadable(id: string, urlRev: number): Promise<boolean> {
    try {
      await this.openUrl(id, urlRev);
      return true;
    } catch (error) {
      const code = error instanceof StoreError ? (error as StoreError).code : '';
      if (code === 'key_unavailable' || code === 'integrity' || code === 'not_found') {
        return false;
      }
      throw error as Error;
    }
  }

  private async openUrl(id: string, urlRev: number): Promise<string> {
    const data = await this.files.read(urlPath(id, urlRev), MAX_URL_SEALED_BYTES);
    if (data === undefined) {
      throw new StoreError('not_found', 'subscription URL is missing');
    }
    const bytes = await this.box.open('url', id, urlRev, data);
    try {
      const url = this.text.decode(bytes);
      subscriptionHost(url);
      return url;
    } catch (error) {
      throw new StoreError('integrity', 'invalid stored subscription URL');
    }
  }

  select(id: string, format?: ProfileFormat): Promise<ProfileMeta | undefined> {
    return this.exclusive(async (): Promise<ProfileMeta | undefined> => {
      const index = await this.load();
      const meta = id.length > 0 ? find(index, id) : undefined;
      if (meta !== undefined && format !== undefined) requireFormat(meta, format);
      index.selected = id;
      await this.save(index);
      return meta === undefined ? undefined : copyMeta(meta);
    });
  }

  readSubscriptionUrl(id: string, expected?: ProfileMeta): Promise<string> {
    return this.exclusive(async (): Promise<string> => {
      const meta = find(await this.load(), id, expected);
      if (meta.source !== 'subscription') {
        throw new StoreError('invalid_argument', 'profile has no subscription URL');
      }
      return this.openUrl(id, meta.urlRev);
    });
  }

  // The UI records a failed read so the profile shows "re-import required"; metadata is kept.
  markUnreadable(id: string): Promise<void> {
    return this.exclusive(async (): Promise<void> => {
      const index = await this.load();
      find(index, id).status = 'unreadable';
      await this.save(index);
    });
  }

  markUrlUnreadable(id: string, expected?: ProfileMeta): Promise<void> {
    return this.exclusive(async (): Promise<void> => {
      const index = await this.load();
      const meta = find(index, id, expected);
      if (meta.source === 'subscription') {
        meta.status = 'url_unreadable';
        await this.save(index);
      }
    });
  }

  // The caller ensures no session uses the profile. The index entry goes first, so a crash
  // leaves only orphan files, which sweep() removes.
  remove(id: string, coreIds: string[], checkRemoval?: () => void): Promise<void> {
    return this.exclusive(async (): Promise<void> => {
      checkCoreIds(coreIds);
      const index = await this.load();
      find(index, id);
      checkRemoval?.();
      index.profiles = index.profiles.filter((profile: ProfileMeta) => profile.id !== id);
      if (index.selected === id) {
        index.selected = '';
      }
      await this.save(index);
      await this.bestEffortRemoveTree(`profiles/${id}`);
      for (const coreId of coreIds) {
        await this.bestEffortRemoveTree(coreDirectory(coreId, id));
      }
    });
  }

  // Removes revisions, leftover temporary files and profile or core directories the index does not reference.
  sweep(coreIds: string[], inUse: () => boolean = () => false): Promise<number> {
    return this.exclusive(async (): Promise<number> => {
      checkCoreIds(coreIds);
      const index = await this.load();
      let removed = 0;
      for (const name of await this.files.list('profiles')) {
        const meta = index.profiles.find((profile: ProfileMeta) => profile.id === name);
        if (meta === undefined) {
          if (inUse()) return removed;
          await this.files.removeTree(`profiles/${name}`);
          removed++;
          continue;
        }
        const keep = `r${meta.current?.rev}.body`;
        const keepUrl = meta.source === 'subscription' ? (meta.urlRev === 0 ? 'url' : `u${meta.urlRev}.url`) : '';
        for (const file of await this.files.list(`profiles/${name}`)) {
          if (file !== keepUrl && file !== keep) {
            if (inUse()) return removed;
            await this.files.remove(`profiles/${name}/${file}`);
            removed++;
          }
        }
      }
      for (const coreId of coreIds) {
        for (const name of await this.files.list(`cores/${coreId}`)) {
          if (!index.profiles.some((profile: ProfileMeta) => profile.id === name)) {
            if (inUse()) return removed;
            await this.files.removeTree(`cores/${coreId}/${name}`);
            removed++;
          }
        }
      }
      return removed;
    });
  }

  private async writeCandidate(id: string, revision: number, body: string,
    validate: Validator): Promise<RevisionInfo> {
    const plaintext = this.text.encode(body);
    if (plaintext.length === 0 || plaintext.length > MAX_BODY_BYTES) {
      throw new StoreError('too_large', 'profile body is empty or exceeds the size limit');
    }
    const path = bodyPath(id, revision);
    await this.files.writeAtomic(path, this.box.plain('body', id, revision, plaintext));
    let result: ValidationResult;
    try {
      // Read the renamed file back and open it before it can become current: what the Extension
      // will read is what was validated (ADR 0009 decision 4).
      const stored = await this.files.read(path, MAX_SEALED_BYTES);
      if (stored === undefined || this.text.decode(await this.box.open('body', id, revision, stored)) !== body) {
        throw new StoreError('integrity', 'stored revision does not read back as written');
      }
      result = await validate(body, formatProfileRef(id, revision));
    } catch (error) {
      await this.bestEffortRemove(path);
      throw error as Error;
    }
    if (!result.ok) {
      await this.bestEffortRemove(path);
      throw new StoreError('invalid_profile', `profile failed validation: ${result.code}`);
    }
    const info = new RevisionInfo();
    info.rev = revision;
    info.savedAt = this.clock();
    info.bytes = plaintext.length;
    return info;
  }

  private newId(): string {
    const bytes = this.random(16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = '';
    bytes.forEach((value: number) => {
      hex += (value < 16 ? '0' : '') + value.toString(16);
    });
    return `${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-` +
      hex.substring(20);
  }

  private save(index: StoreIndex): Promise<void> {
    const encoded = this.text.encode(JSON.stringify(index));
    if (encoded.length > MAX_INDEX_BYTES) {
      throw new StoreError('too_large', 'profile index exceeds the size limit');
    }
    return this.files.writeAtomic(INDEX, encoded);
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.then((): void => undefined, (): void => undefined);
    return result;
  }
}

// A rename is harmless. A URL edit or body replacement invalidates an outstanding download.
export function sameProfileRevision(a: ProfileMeta, b: ProfileMeta): boolean {
  return a.id === b.id && a.source === b.source && a.family === b.family && a.dialect === b.dialect &&
    a.urlRev === b.urlRev &&
    a.current?.rev === b.current?.rev && a.nextRev === b.nextRev;
}

function find(index: StoreIndex, id: string, expected?: ProfileMeta): ProfileMeta {
  const meta = index.profiles.find((profile: ProfileMeta) => profile.id === id);
  if (expected !== undefined && (meta === undefined || !sameProfileRevision(meta, expected))) {
    throw new StoreError('stale_refresh', 'profile changed during refresh');
  }
  if (meta === undefined) {
    throw new StoreError('not_found', 'profile does not exist');
  }
  return meta;
}

function checkCoreIds(coreIds: string[]): void {
  if (!coreIds.every((coreId: string) => CORE_ID.test(coreId))) {
    throw new StoreError('invalid_argument', 'invalid core id');
  }
}

function checkName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(trimmed) ||
    BIDI.test(trimmed)) {
    throw new StoreError('invalid_argument', 'profile name is empty, too long or has control or direction characters');
  }
  return trimmed;
}

function copyMeta(meta: ProfileMeta): ProfileMeta {
  return parseMeta(JSON.parse(JSON.stringify(meta)) as ProfileMeta);
}

function parseRevision(value: RevisionInfo | null): RevisionInfo | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'object' || !Number.isInteger(value.rev) || value.rev < 1 ||
    typeof value.savedAt !== 'number' || !Number.isInteger(value.bytes) || value.bytes < 1 ||
    value.bytes > MAX_BODY_BYTES) {
    throw new StoreError('corrupt_index', 'index has an invalid revision');
  }
  const info = new RevisionInfo();
  info.rev = value.rev;
  info.savedAt = value.savedAt;
  info.bytes = value.bytes;
  return info;
}

function copyQuota(quota: SubscriptionQuota): SubscriptionQuota {
  const copy = new SubscriptionQuota();
  copy.upload = quota.upload;
  copy.download = quota.download;
  copy.total = quota.total;
  copy.expire = quota.expire;
  return copy;
}

function applySummaryPatch(meta: ProfileMeta, summary?: ProfileSummaryPatch): void {
  if (summary === undefined) {
    return;
  }
  if (summary.quota !== undefined) {
    meta.quota = summary.quota === null ? null : copyQuota(summary.quota);
  }
  if (summary.nodeCount !== undefined && Number.isInteger(summary.nodeCount) && summary.nodeCount >= 0) {
    meta.nodeCount = summary.nodeCount;
  }
  if (summary.appScope === 'all' || summary.appScope === 'only' || summary.appScope === 'except') {
    meta.appScope = summary.appScope;
  }
  if (summary.appCount !== undefined && Number.isInteger(summary.appCount) && summary.appCount >= 0) {
    meta.appCount = summary.appCount;
  }
  if (summary.skippedNotesCount !== undefined && Number.isInteger(summary.skippedNotesCount) &&
    summary.skippedNotesCount >= 0) {
    meta.skippedNotesCount = summary.skippedNotesCount;
  }
}

function parseQuota(value: SubscriptionQuota | null | undefined): SubscriptionQuota | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'object') {
    throw new StoreError('corrupt_index', 'index has an invalid quota');
  }
  const fields = [value.upload, value.download, value.total, value.expire];
  for (let i = 0; i < fields.length; i++) {
    const n = fields[i];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) {
      throw new StoreError('corrupt_index', 'index has an invalid quota number');
    }
  }
  const q = new SubscriptionQuota();
  q.upload = value.upload;
  q.download = value.download;
  q.total = value.total;
  q.expire = value.expire;
  return q;
}

function parseNonNegInt(value: number | undefined, fieldName: string): number {
  if (value === undefined) {
    return 0;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new StoreError('corrupt_index', `index has an invalid ${fieldName}`);
  }
  return value;
}

function parseMeta(value: ProfileMeta): ProfileMeta {
  if (value === null || typeof value !== 'object' || typeof value.id !== 'string' || !ID.test(value.id) ||
    typeof value.name !== 'string' || (value.source !== 'file' && value.source !== 'subscription') ||
    typeof value.family !== 'string' || typeof value.dialect !== 'string' || typeof value.host !== 'string' ||
    (value.status !== 'ok' && value.status !== 'unreadable' && value.status !== 'url_unreadable') || typeof value.updatedAt !== 'number') {
    throw new StoreError('corrupt_index', 'index has an invalid profile entry');
  }
  const meta = new ProfileMeta();
  meta.id = value.id;
  meta.name = value.name;
  meta.source = value.source;
  meta.family = value.family;
  meta.dialect = value.dialect;
  meta.host = value.host;
  meta.current = parseRevision(value.current);
  const previous = value.previous === undefined ? null : parseRevision(value.previous);
  meta.status = value.status;
  meta.updatedAt = value.updatedAt;
  meta.quota = parseQuota(value.quota);
  meta.nodeCount = parseNonNegInt(value.nodeCount, 'nodeCount');
  if (value.appScope === undefined) {
    meta.appScope = 'all';
  } else if (value.appScope === 'all' || value.appScope === 'only' || value.appScope === 'except') {
    meta.appScope = value.appScope;
  } else {
    throw new StoreError('corrupt_index', 'index has an invalid appScope');
  }
  meta.appCount = parseNonNegInt(value.appCount, 'appCount');
  meta.skippedNotesCount = parseNonNegInt(value.skippedNotesCount, 'skippedNotesCount');
  if (value.lastRefreshErrorCode !== undefined) {
    if (typeof value.lastRefreshErrorCode !== 'string' || value.lastRefreshErrorCode.length > 64) {
      throw new StoreError('corrupt_index', 'index has an invalid lastRefreshErrorCode');
    }
    meta.lastRefreshErrorCode = value.lastRefreshErrorCode;
  }
  meta.lastRefreshFailedAt = parseNonNegInt(value.lastRefreshFailedAt, 'lastRefreshFailedAt');
  meta.urlRev = parseNonNegInt(value.urlRev, 'urlRev');
  if (meta.current === null || (previous !== null && previous.rev >= meta.current.rev)) {
    throw new StoreError('corrupt_index', 'index has inconsistent revisions');
  }
  const minNext = meta.current.rev + 1;
  if (value.nextRev === undefined) {
    meta.nextRev = minNext;
  } else if (typeof value.nextRev !== 'number' || !Number.isInteger(value.nextRev) || value.nextRev < minNext) {
    throw new StoreError('corrupt_index', 'index has an invalid nextRev');
  } else {
    meta.nextRev = value.nextRev;
  }
  return meta;
}

function parseIndex(text: string): StoreIndex {
  let value: StoreIndex;
  try {
    value = JSON.parse(text) as StoreIndex;
  } catch (error) {
    throw new StoreError('corrupt_index', 'index is not JSON');
  }
  if (value === null || typeof value !== 'object' || value.format !== 1 || typeof value.selected !== 'string' ||
    !Array.isArray(value.profiles)) {
    throw new StoreError('corrupt_index', 'index has an unknown format');
  }
  const index = new StoreIndex();
  index.profiles = value.profiles.map((meta: ProfileMeta) => parseMeta(meta));
  const ids = index.profiles.map((meta: ProfileMeta) => meta.id);
  if (new Set<string>(ids).size !== ids.length ||
    (value.selected.length > 0 && !ids.includes(value.selected))) {
    throw new StoreError('corrupt_index', 'index has duplicate or dangling profile ids');
  }
  index.selected = value.selected;
  return index;
}
