import { StoreError } from './Ports';
import {
  formatProfileRef, MAX_BODY_BYTES, MAX_NAME_LENGTH, MAX_URL_LENGTH, NewProfile, ProfileAppScope,
  ProfileEditChanges, ProfileMeta, ProfileStore, ProfileSummaryPatch, subscriptionHost, SubscriptionQuota,
  ValidationResult
} from './ProfileStore';

const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_REDIRECTS = 3;
const MAX_ALLOWED_REDIRECTS = 5;
export const MAX_USERINFO_HEADER_LENGTH = 512;

function sanitizeDiagnosticCode(code: string): string {
  const trimmed = code.trim();
  const cleaned = trimmed.replace(/[^a-z0-9_:.\[\]$+-]/gi, '_').slice(0, 96);
  return cleaned.length > 0 ? cleaned : 'invalid_profile';
}

export type ProfileActionErrorCode =
  'vpn_active_disconnect_required' | 'invalid_url' | 'network_error' | 'http_status' |
  'redirect_refused' | 'too_large' | 'invalid_utf8' | 'invalid_profile' | 'url_unreadable' |
  'store_error' | 'not_found' | 'invalid_argument';

/** Safe action error: message carries only diagnostic codes, never URLs, credentials or bodies. */
export class ProfileActionError extends Error {
  readonly code: ProfileActionErrorCode;
  readonly detailCode: string;
  readonly httpStatus: number;

  constructor(code: ProfileActionErrorCode, detailCode: string = '', httpStatus: number = 0) {
    super(detailCode.length > 0 ? `${code}: ${detailCode}` : code);
    this.code = code;
    this.detailCode = detailCode;
    this.httpStatus = httpStatus;
  }
}

export interface FetchResponse {
  statusCode: number;
  location: string;
  body: Uint8Array;
  userInfoHeader?: string;
  contentDisposition?: string;
}

export interface SubscriptionDownloadResult {
  body: string;
  quota: SubscriptionQuota | null;
  suggestedName?: string;
}

export interface HttpTransport {
  get(url: string, timeoutMs: number, maxBytes: number): Promise<FetchResponse>;
}

export interface DownloadOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

export interface ProfileValidation {
  ok: boolean;
  code: string;
  notes: string[];
  nodeCount?: number;
  appScope?: ProfileAppScope;
  appCount?: number;
}

export type ProfileChecker = (body: string) => ProfileValidation | Promise<ProfileValidation>;

export interface ProfileOperationResult {
  meta: ProfileMeta;
  notes: string[];
  changed?: boolean;
}

export interface ProfileManagerOptions {
  store: ProfileStore;
  coreIds: string[];
  family: string;
  dialect: string;
  maxConfigBytes: number;
  check: ProfileChecker;
  downloader: SubscriptionDownloader;
  isVpnActive: () => boolean;
  getRunningProfileId?: () => string;
}

/** Strict RFC 3629 UTF-8 decoder: rejects invalid leads, overlongs, surrogates, >0x10FFFF and truncation. */
export function decodeStrictUtf8(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let chunk = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    let cp = 0;
    let extra = 0;
    if (b0 <= 0x7f) {
      cp = b0;
      extra = 0;
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      cp = b0 & 0x1f;
      extra = 1;
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      cp = b0 & 0x0f;
      extra = 2;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      cp = b0 & 0x07;
      extra = 3;
    } else {
      throw new ProfileActionError('invalid_utf8', 'invalid_utf8_lead');
    }
    if (i + extra >= bytes.length) {
      throw new ProfileActionError('invalid_utf8', 'truncated_utf8');
    }
    for (let k = 1; k <= extra; k++) {
      const bk = bytes[i + k];
      if ((bk & 0xc0) !== 0x80) {
        throw new ProfileActionError('invalid_utf8', 'invalid_utf8_continuation');
      }
      cp = (cp << 6) | (bk & 0x3f);
    }
    if ((extra === 2 && cp < 0x800) || (extra === 3 && cp < 0x10000) ||
      (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) {
      throw new ProfileActionError('invalid_utf8', 'invalid_utf8_codepoint');
    }
    if (cp <= 0xffff) {
      chunk += String.fromCharCode(cp);
    } else {
      const shifted = cp - 0x10000;
      chunk += String.fromCharCode(0xd800 + (shifted >> 10), 0xdc00 + (shifted & 0x3ff));
    }
    if (chunk.length >= 4096) {
      chunks.push(chunk);
      chunk = '';
    }
    i += 1 + extra;
  }
  if (chunk.length > 0) {
    chunks.push(chunk);
  }
  return chunks.join('');
}

function removeDotSegments(rawPath: string): string {
  let input = rawPath;
  let output = '';
  while (input.length > 0) {
    if (input.startsWith('../')) {
      input = input.substring(3);
    } else if (input.startsWith('./')) {
      input = input.substring(2);
    } else if (input.startsWith('/./')) {
      input = '/' + input.substring(3);
    } else if (input === '/.') {
      input = '/';
    } else if (input.startsWith('/../')) {
      input = '/' + input.substring(4);
      const lastSlash = output.lastIndexOf('/');
      output = lastSlash >= 0 ? output.substring(0, lastSlash) : '';
    } else if (input === '/..') {
      input = '/';
      const lastSlash = output.lastIndexOf('/');
      output = lastSlash >= 0 ? output.substring(0, lastSlash) : '';
    } else if (input === '.' || input === '..') {
      input = '';
    } else {
      let nextSlash = input.indexOf('/', input.startsWith('/') ? 1 : 0);
      if (nextSlash < 0) {
        nextSlash = input.length;
      }
      output += input.substring(0, nextSlash);
      input = input.substring(nextSlash);
    }
  }
  return output;
}

function normalizePath(path: string): string {
  const queryIdx = path.indexOf('?');
  const fragIdx = path.indexOf('#');
  let split = path.length;
  if (queryIdx >= 0 && queryIdx < split) {
    split = queryIdx;
  }
  if (fragIdx >= 0 && fragIdx < split) {
    split = fragIdx;
  }
  const rawPath = path.substring(0, split);
  const suffix = path.substring(split);
  const normalized = removeDotSegments(rawPath);
  return (normalized.startsWith('/') ? normalized : '/' + normalized) + suffix;
}

function splitBase(baseUrl: string): [string, string, string] {
  const afterScheme = baseUrl.substring(8); // after 'https://'
  const slash = afterScheme.indexOf('/');
  const q = afterScheme.indexOf('?');
  const h = afterScheme.indexOf('#');
  let cut = afterScheme.length;
  if (slash >= 0 && slash < cut) {
    cut = slash;
  }
  if (q >= 0 && q < cut) {
    cut = q;
  }
  if (h >= 0 && h < cut) {
    cut = h;
  }
  const origin = 'https://' + afterScheme.substring(0, cut);
  const rest = afterScheme.substring(cut);
  const rq = rest.indexOf('?');
  const rh = rest.indexOf('#');
  let pathEnd = rest.length;
  if (rq >= 0 && rq < pathEnd) {
    pathEnd = rq;
  }
  if (rh >= 0 && rh < pathEnd) {
    pathEnd = rh;
  }
  const basePath = pathEnd > 0 ? rest.substring(0, pathEnd) : '/';
  let baseQuery = '';
  if (rq >= 0 && (rh < 0 || rq < rh)) {
    baseQuery = rh >= 0 ? rest.substring(rq, rh) : rest.substring(rq);
  }
  return [origin, basePath.startsWith('/') ? basePath : '/' + basePath, baseQuery];
}

/** Resolves an HTTP redirect Location against an https base URL, refusing non-https schemes. */
export function resolveHttpsRedirect(baseUrl: string, location: string): string {
  validateSubscriptionUrl(baseUrl);
  const trimmed = location.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH || /[\s\u0000-\u001f\u007f\\]/.test(trimmed)) {
    throw new ProfileActionError('redirect_refused', 'redirect_invalid_location');
  }
  let resolved = '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    if (!/^https:\/\//i.test(trimmed)) {
      throw new ProfileActionError('redirect_refused', 'redirect_non_https');
    }
    resolved = trimmed;
  } else if (trimmed.startsWith('//')) {
    resolved = 'https:' + trimmed;
  } else {
    const parts = splitBase(baseUrl);
    const origin = parts[0];
    const basePath = parts[1];
    const baseQuery = parts[2];
    if (trimmed.startsWith('/')) {
      resolved = origin + normalizePath(trimmed);
    } else if (trimmed.startsWith('?')) {
      resolved = origin + basePath + trimmed;
    } else if (trimmed.startsWith('#')) {
      resolved = origin + basePath + baseQuery + trimmed;
    } else {
      const lastSlash = basePath.lastIndexOf('/');
      const dir = lastSlash >= 0 ? basePath.substring(0, lastSlash + 1) : '/';
      resolved = origin + normalizePath(dir + trimmed);
    }
  }
  if (resolved.length > MAX_URL_LENGTH) {
    throw new ProfileActionError('redirect_refused', 'redirect_url_too_long');
  }
  try {
    subscriptionHost(resolved);
  } catch (_error) {
    throw new ProfileActionError('redirect_refused', 'redirect_invalid_target');
  }
  return resolved;
}

function validateSubscriptionUrl(url: string): void {
  try {
    subscriptionHost(url);
  } catch (_error) {
    throw new ProfileActionError('invalid_url', 'invalid_subscription_url');
  }
}

function validateProfileName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(trimmed) ||
    BIDI.test(trimmed)) {
    throw new ProfileActionError('invalid_argument', 'invalid_profile_name');
  }
  return trimmed;
}

export function parseSubscriptionUserInfo(header: string | undefined): SubscriptionQuota | null {
  if (typeof header !== 'string') {
    return null;
  }
  const stripped = header.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (stripped.length === 0 || stripped.length > MAX_USERINFO_HEADER_LENGTH) {
    return null;
  }
  const quota = new SubscriptionQuota();
  let recognized = false;
  const parts = stripped.split(';');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim();
    if (part.length === 0) {
      continue;
    }
    const eq = part.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const rawVal = part.slice(eq + 1).trim();
    if (key !== 'upload' && key !== 'download' && key !== 'total' && key !== 'expire') {
      continue;
    }
    if (!/^(0|[1-9][0-9]{0,15})$/.test(rawVal)) {
      return null;
    }
    const num = Number(rawVal);
    if (!Number.isSafeInteger(num) || num < 0) {
      return null;
    }
    recognized = true;
    if (key === 'upload') {
      quota.upload = num;
    } else if (key === 'download') {
      quota.download = num;
    } else if (key === 'total') {
      quota.total = num;
    } else if (key === 'expire') {
      quota.expire = num;
    }
  }
  return recognized ? quota : null;
}

export function suggestProfileName(rawName: string, fallbackSource: string): string {
  const cleanUser = rawName.replace(CONTROL, '').replace(BIDI, '').trim();
  if (cleanUser.length > 0) {
    return cleanUser.slice(0, MAX_NAME_LENGTH);
  }
  let candidate = fallbackSource.trim();
  if (/^https:\/\//i.test(candidate)) {
    try {
      candidate = subscriptionHost(candidate);
    } catch (_error) {
      candidate = '';
    }
  } else {
    const slash = Math.max(candidate.lastIndexOf('/'), candidate.lastIndexOf('\\'));
    if (slash >= 0) {
      candidate = candidate.slice(slash + 1);
    }
    candidate = candidate.replace(/\.json$/i, '');
  }
  const sanitized = candidate.replace(CONTROL, '').replace(BIDI, '').trim().slice(0, MAX_NAME_LENGTH);
  return sanitized.length > 0 ? sanitized : '未命名配置';
}

// RFC 6266 / 8187. A malformed suggestion never invalidates a usable subscription.
function dispositionName(header: string | undefined): string {
  if (typeof header !== 'string' || header.length > 1024 || CONTROL.test(header)) {
    return '';
  }
  const separator = header.indexOf(';');
  if (separator < 0 || !/^(attachment|inline)$/i.test(header.slice(0, separator).trim())) {
    return '';
  }
  const seen = new Set<string>();
  let plain = '';
  let extended = '';
  let rest = header.slice(separator);
  while (rest.length > 0) {
    const match = /^;\s*([\w*-]+)\s*=\s*(?:"([^"\\]*)"|([^,;"\s]+))\s*/.exec(rest);
    if (match === null) {
      return '';
    }
    rest = rest.slice(match[0].length);
    const key = match[1].toLowerCase();
    if (seen.has(key)) {
      return '';
    }
    seen.add(key);
    if (key === 'filename') {
      plain = match[2] ?? match[3] ?? '';
    } else if (key === 'filename*' && match[3]) {
      const encoded = /^utf-8'[a-z0-9-]*'([^']+)$/i.exec(match[3]);
      if (encoded !== null) {
        try {
          extended = decodeURIComponent(encoded[1]);
        } catch (_error) {
          // Malformed UTF-8 or percent escapes. The ordinary filename may still be usable.
          extended = '';
        }
      }
    }
  }
  const filename = extended || plain;
  return CONTROL.test(filename) ? '' : filename.trim().replace(/\.json$/i, '').trim();
}

function safeSubscriptionName(header: string | undefined, urls: string[]): string {
  const name = dispositionName(header);
  if (!name || name.length > MAX_NAME_LENGTH || BIDI.test(name) ||
    /[\/\\:@?#%=&\u007f-\u009f\u200b-\u200d\u2028\u2029\ufeff]|^\.+$/.test(name) ||
    /[a-z0-9_-]{24,}|\d{12,}/i.test(name)) {
    return '';
  }
  // A service can echo a short secret from a path or query in an otherwise ordinary filename.
  const folded = name.toLowerCase();
  for (const url of urls) {
    try {
      const parts = decodeURIComponent(url).toLowerCase().split(/[\/?&#=:@]/);
      if (parts.some((part: string): boolean => part === folded || (part.length >= 4 && folded.includes(part)))) {
        return '';
      }
    } catch (_error) {
      return '';
    }
  }
  return name;
}

export class SubscriptionDownloader {
  private readonly transport: HttpTransport;
  private beforeHop?: () => void;

  constructor(transport: HttpTransport, beforeHop?: () => void) {
    this.transport = transport;
    this.beforeHop = beforeHop;
  }

  setBeforeHop(beforeHop?: () => void): void {
    this.beforeHop = beforeHop;
  }

  async download(url: string, options?: DownloadOptions): Promise<string> {
    const res = await this.downloadWithMeta(url, options);
    return res.body;
  }

  async downloadWithMeta(url: string, options?: DownloadOptions): Promise<SubscriptionDownloadResult> {
    validateSubscriptionUrl(url);
    const maxBytes = options?.maxBytes !== undefined ? options.maxBytes : MAX_BODY_BYTES;
    const timeoutMs = options?.timeoutMs !== undefined ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    const maxRedirects = options?.maxRedirects !== undefined ? options.maxRedirects : DEFAULT_MAX_REDIRECTS;
    if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BODY_BYTES) {
      throw new ProfileActionError('invalid_argument', 'invalid_max_bytes');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new ProfileActionError('invalid_argument', 'invalid_timeout');
    }
    if (!Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > MAX_ALLOWED_REDIRECTS) {
      throw new ProfileActionError('invalid_argument', 'invalid_redirect_limit');
    }

    let currentUrl = url;
    const requestUrls = [url];
    for (let hop = 0; hop <= MAX_ALLOWED_REDIRECTS + 1; hop++) {
      if (hop > 0 && this.beforeHop !== undefined) {
        this.beforeHop();
      }
      let response: FetchResponse;
      try {
        response = await this.transport.get(currentUrl, timeoutMs, maxBytes + 1);
      } catch (error) {
        if (error instanceof ProfileActionError) {
          throw error;
        }
        throw new ProfileActionError('network_error', 'fetch_failed');
      }
      if (response.body.length > maxBytes) {
        throw new ProfileActionError('too_large', 'response_too_large');
      }
      const status = response.statusCode;
      if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
        if (hop >= maxRedirects) {
          throw new ProfileActionError('redirect_refused', 'redirect_limit');
        }
        currentUrl = resolveHttpsRedirect(currentUrl, response.location);
        requestUrls.push(currentUrl);
        continue;
      }
      if (status < 200 || status >= 300) {
        throw new ProfileActionError('http_status', `http_${status}`, status);
      }
      if (response.body.length === 0) {
        throw new ProfileActionError('invalid_profile', 'empty_body');
      }
      return {
        body: decodeStrictUtf8(response.body),
        quota: parseSubscriptionUserInfo(response.userInfoHeader),
        suggestedName: safeSubscriptionName(response.contentDisposition, requestUrls)
      };
    }
    throw new ProfileActionError('redirect_refused', 'redirect_limit');
  }
}

function mapStoreError(error: Object, fallback: ProfileActionErrorCode = 'store_error'): ProfileActionError {
  if (error instanceof ProfileActionError) {
    return error;
  }
  if (error instanceof StoreError) {
    const storeErr = error as StoreError;
    if (storeErr.code === 'too_large') {
      return new ProfileActionError('too_large', 'store_too_large');
    }
    if (storeErr.code === 'not_found') {
      return new ProfileActionError('not_found', 'store_not_found');
    }
    if (storeErr.code === 'invalid_argument') {
      return new ProfileActionError('invalid_argument', 'store_invalid_argument');
    }
    if (storeErr.code === 'invalid_profile') {
      return new ProfileActionError('invalid_profile', sanitizeDiagnosticCode(storeErr.message));
    }
    return new ProfileActionError(fallback, storeErr.code);
  }
  return new ProfileActionError(fallback, 'store_error');
}

// If recording a failure also fails, the controller can still display the original failure
// for this revision. A superseded operation must never report an error against its replacement.
function throwIfStaleRefresh(error: Object): void {
  if (error instanceof StoreError && error.code === 'stale_refresh') throw mapStoreError(error);
}

export class ProfileManager {
  private readonly store: ProfileStore;
  private readonly coreIds: string[];
  private readonly family: string;
  private readonly dialect: string;
  private readonly maxConfigBytes: number;
  private readonly check: ProfileChecker;
  private readonly downloader: SubscriptionDownloader;
  private readonly isVpnActive: () => boolean;
  private readonly getRunningProfileId?: () => string;

  constructor(options: ProfileManagerOptions) {
    this.store = options.store;
    this.coreIds = options.coreIds.slice();
    this.family = options.family;
    this.dialect = options.dialect;
    this.maxConfigBytes = options.maxConfigBytes;
    this.check = options.check;
    this.downloader = options.downloader;
    this.isVpnActive = options.isVpnActive;
    this.getRunningProfileId = options.getRunningProfileId;
  }

  list(): Promise<ProfileMeta[]> {
    return this.store.list();
  }

  selectedId(): Promise<string> {
    return this.store.selected();
  }

  async select(id: string): Promise<ProfileMeta> {
    if (id.trim().length === 0) {
      throw new ProfileActionError('invalid_argument', 'empty_profile_id');
    }
    try {
      await this.store.select(id);
      const profiles = await this.store.list();
      const found = profiles.find((item: ProfileMeta) => item.id === id);
      if (found === undefined) {
        throw new ProfileActionError('not_found', 'profile_not_found');
      }
      return found;
    } catch (error) {
      throw mapStoreError(error as Object);
    }
  }

  async importFile(name: string, body: string, selectAfter: boolean): Promise<ProfileOperationResult> {
    const cleanName = validateProfileName(name);
    const input = new NewProfile();
    input.name = cleanName;
    input.source = 'file';
    input.family = this.family;
    input.dialect = this.dialect;
    input.body = body;
    return this.createValidated(input, selectAfter);
  }

  async addSubscription(name: string, url: string, selectAfter: boolean): Promise<ProfileOperationResult> {
    const cleanName = name.trim() ? validateProfileName(name) : '';
    validateSubscriptionUrl(url);
    const downloadOpts: DownloadOptions = { maxBytes: this.maxConfigBytes };
    const downloaded = await this.downloader.downloadWithMeta(url, downloadOpts);
    const input = new NewProfile();
    input.name = cleanName || downloaded.suggestedName || suggestProfileName('', url);
    input.source = 'subscription';
    input.family = this.family;
    input.dialect = this.dialect;
    input.body = downloaded.body;
    input.subscriptionUrl = url;
    input.quota = downloaded.quota;
    return this.createValidated(input, selectAfter);
  }

  private async readExistingBody(existing: ProfileMeta): Promise<string | undefined> {
    if (existing.current === null) {
      return undefined;
    }
    try {
      return await this.store.readBody(formatProfileRef(existing.id, existing.current.rev));
    } catch (_error) {
      return undefined;
    }
  }

  async refreshSubscription(id: string, target?: ProfileMeta): Promise<ProfileOperationResult> {
    const existing = target ?? (await this.store.list()).find((item: ProfileMeta) => item.id === id);
    if (existing === undefined) {
      throw new ProfileActionError('not_found', 'profile_not_found');
    }
    if (existing.source !== 'subscription') {
      throw new ProfileActionError('invalid_argument', 'profile_not_subscription');
    }
    let url = '';
    try {
      url = await this.store.readSubscriptionUrl(id, existing);
    } catch (error) {
      if (error instanceof StoreError) {
        const code = (error as StoreError).code;
        if (code === 'key_unavailable' || code === 'integrity' || code === 'not_found') {
          await this.store.markUrlUnreadable(id, existing).catch(throwIfStaleRefresh);
          throw new ProfileActionError('url_unreadable', code);
        }
      }
      throw mapStoreError(error as Object);
    }
    const downloadOpts: DownloadOptions = { maxBytes: this.maxConfigBytes };
    let downloaded: SubscriptionDownloadResult;
    try {
      downloaded = await this.downloader.downloadWithMeta(url, downloadOpts);
    } catch (error) {
      const code = error instanceof ProfileActionError ? error.code : 'network_error';
      await this.store.recordRefreshFailure(id, code, existing).catch(throwIfStaleRefresh);
      throw error as Error;
    }
    const previousBody = await this.readExistingBody(existing);
    if (previousBody !== undefined && previousBody === downloaded.body) {
      const checked = await this.check(downloaded.body);
      if (!checked.ok) {
        const checkCode = sanitizeDiagnosticCode(checked.code);
        await this.store.recordRefreshFailure(id, checkCode, existing).catch(throwIfStaleRefresh);
        throw new ProfileActionError('invalid_profile', checkCode);
      }
      const summary: ProfileSummaryPatch = {
        quota: downloaded.quota,
        nodeCount: checked.nodeCount,
        appScope: checked.appScope,
        appCount: checked.appCount,
        skippedNotesCount: checked.notes.length
      };
      try {
        const meta = await this.store.touchMetadata(id, summary, existing);
        return { meta: meta, notes: checked.notes, changed: false };
      } catch (error) {
        throwIfStaleRefresh(error as Object);
        const errCode = error instanceof ProfileActionError ? error.code : 'store_error';
        await this.store.recordRefreshFailure(id, errCode, existing).catch(throwIfStaleRefresh);
        throw mapStoreError(error as Object);
      }
    }
    let notes: string[] = [];
    let checkFailed = false;
    let checkCode = '';
    const summary: ProfileSummaryPatch = { quota: downloaded.quota };
    try {
      const meta = await this.store.update(id, downloaded.body, async (candidate: string): Promise<ValidationResult> => {
        const checked = await this.check(candidate);
        notes = checked.notes;
        summary.nodeCount = checked.nodeCount;
        summary.appScope = checked.appScope;
        summary.appCount = checked.appCount;
        summary.skippedNotesCount = notes.length;
        if (!checked.ok) {
          checkFailed = true;
          checkCode = sanitizeDiagnosticCode(checked.code);
        }
        const result = new ValidationResult();
        result.ok = checked.ok;
        result.code = checked.ok ? '' : checkCode;
        return result;
      }, summary, existing);
      return { meta: meta, notes: notes, changed: true };
    } catch (error) {
      throwIfStaleRefresh(error as Object);
      if (checkFailed) {
        await this.store.recordRefreshFailure(id, checkCode, existing).catch(throwIfStaleRefresh);
        throw new ProfileActionError('invalid_profile', checkCode);
      }
      const errCode = error instanceof ProfileActionError ? error.code : 'store_error';
      await this.store.recordRefreshFailure(id, errCode, existing).catch(throwIfStaleRefresh);
      throw mapStoreError(error as Object);
    }
  }

  async renameProfile(id: string, name: string): Promise<ProfileMeta> {
    const cleanName = validateProfileName(name);
    try {
      return await this.store.rename(id, cleanName);
    } catch (error) {
      throw mapStoreError(error as Object);
    }
  }

  async replaceLocalProfile(id: string, body: string): Promise<ProfileOperationResult> {
    const list = await this.store.list();
    const existing = list.find((item: ProfileMeta) => item.id === id);
    if (existing === undefined) {
      throw new ProfileActionError('not_found', 'profile_not_found');
    }
    if (existing.source !== 'file') {
      throw new ProfileActionError('invalid_argument', 'profile_not_local_file');
    }
    const previousBody = await this.readExistingBody(existing);
    if (previousBody !== undefined && previousBody === body) {
      const checked = await this.check(body);
      if (!checked.ok) {
        throw new ProfileActionError('invalid_profile', sanitizeDiagnosticCode(checked.code));
      }
      const summary: ProfileSummaryPatch = {
        nodeCount: checked.nodeCount,
        appScope: checked.appScope,
        appCount: checked.appCount,
        skippedNotesCount: checked.notes.length
      };
      try {
        const meta = await this.store.touchMetadata(id, summary);
        return { meta: meta, notes: checked.notes, changed: false };
      } catch (error) {
        throw mapStoreError(error as Object);
      }
    }
    let notes: string[] = [];
    let checkFailed = false;
    let checkCode = '';
    const summary: ProfileSummaryPatch = {};
    try {
      const meta = await this.store.update(id, body, async (candidate: string): Promise<ValidationResult> => {
        const checked = await this.check(candidate);
        notes = checked.notes;
        summary.nodeCount = checked.nodeCount;
        summary.appScope = checked.appScope;
        summary.appCount = checked.appCount;
        summary.skippedNotesCount = notes.length;
        if (!checked.ok) {
          checkFailed = true;
          checkCode = sanitizeDiagnosticCode(checked.code);
        }
        const result = new ValidationResult();
        result.ok = checked.ok;
        result.code = checked.ok ? '' : checkCode;
        return result;
      }, summary);
      return { meta: meta, notes: notes, changed: true };
    } catch (error) {
      if (checkFailed) {
        throw new ProfileActionError('invalid_profile', checkCode);
      }
      throw mapStoreError(error as Object);
    }
  }

  async updateSubscriptionUrl(id: string, url: string): Promise<ProfileMeta> {
    validateSubscriptionUrl(url);
    try {
      return await this.store.setSubscriptionUrl(id, url);
    } catch (error) {
      throw mapStoreError(error as Object);
    }
  }

  async editProfile(id: string, changes: ProfileEditChanges): Promise<ProfileMeta> {
    const cleanChanges: ProfileEditChanges = {};
    if (changes.name !== undefined) {
      cleanChanges.name = validateProfileName(changes.name);
    }
    if (changes.subscriptionUrl !== undefined) {
      validateSubscriptionUrl(changes.subscriptionUrl);
      cleanChanges.subscriptionUrl = changes.subscriptionUrl;
    }
    try {
      return await this.store.edit(id, cleanChanges);
    } catch (error) {
      throw mapStoreError(error as Object);
    }
  }

  async rollback(id: string): Promise<ProfileOperationResult> {
    let notes: string[] = [];
    let checkFailed = false;
    let checkCode = '';
    const summary: ProfileSummaryPatch = {};
    try {
      const meta = await this.store.rollback(id, async (candidate: string): Promise<ValidationResult> => {
        const checked = await this.check(candidate);
        notes = checked.notes;
        summary.nodeCount = checked.nodeCount;
        summary.appScope = checked.appScope;
        summary.appCount = checked.appCount;
        summary.skippedNotesCount = notes.length;
        if (!checked.ok) {
          checkFailed = true;
          checkCode = sanitizeDiagnosticCode(checked.code);
        }
        const result = new ValidationResult();
        result.ok = checked.ok;
        result.code = checked.ok ? '' : checkCode;
        return result;
      }, summary);
      return { meta: meta, notes: notes, changed: true };
    } catch (error) {
      if (checkFailed) {
        throw new ProfileActionError('invalid_profile', checkCode);
      }
      throw mapStoreError(error as Object);
    }
  }

  async deleteProfile(id: string): Promise<void> {
    this.requireProfileNotRunning(id);
    try {
      await this.store.remove(id, this.coreIds);
    } catch (error) {
      throw mapStoreError(error as Object);
    }
  }

  async sweep(): Promise<number> {
    this.requireDisconnected();
    try {
      return await this.store.sweep(this.coreIds);
    } catch (error) {
      throw mapStoreError(error as Object);
    }
  }

  private async createValidated(input: NewProfile, selectAfter: boolean): Promise<ProfileOperationResult> {
    let notes: string[] = [];
    let checkFailed = false;
    let checkCode = '';
    try {
      const meta = await this.store.create(input, async (candidate: string): Promise<ValidationResult> => {
        const checked = await this.check(candidate);
        notes = checked.notes;
        input.nodeCount = checked.nodeCount;
        input.appScope = checked.appScope;
        input.appCount = checked.appCount;
        input.skippedNotesCount = notes.length;
        if (!checked.ok) {
          checkFailed = true;
          checkCode = sanitizeDiagnosticCode(checked.code);
        }
        const result = new ValidationResult();
        result.ok = checked.ok;
        result.code = checked.ok ? '' : checkCode;
        return result;
      }, selectAfter);
      return { meta: meta, notes: notes, changed: true };
    } catch (error) {
      if (checkFailed) {
        throw new ProfileActionError('invalid_profile', checkCode);
      }
      throw mapStoreError(error as Object);
    }
  }

  private requireProfileNotRunning(id: string): void {
    if (!this.isVpnActive()) {
      return;
    }
    const runningId = this.getRunningProfileId !== undefined ? this.getRunningProfileId() : '';
    if (runningId.length === 0 || runningId === id) {
      throw new ProfileActionError('vpn_active_disconnect_required', 'disconnect_before_profile_change');
    }
  }

  private requireDisconnected(): void {
    if (this.isVpnActive()) {
      throw new ProfileActionError('vpn_active_disconnect_required', 'disconnect_before_profile_change');
    }
  }
}

export function formatProfileRefSafe(meta: ProfileMeta): string {
  return meta.current !== null ? formatProfileRef(meta.id, meta.current.rev) : '';
}
