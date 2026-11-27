import { BusinessError } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { FetchResponse, HttpTransport, ProfileActionError } from '../ProfileManager';

const ERR_WRITE_FAILED = 2300023;
const ERR_TIMED_OUT = 2300028;
const ERR_TOO_MANY_REDIRECTS = 2300047;
const ERR_FILESIZE_EXCEEDED = 2300063;

function extractLocation(header: Object | null | undefined): string {
  if (header === undefined || header === null || typeof header !== 'object') {
    return '';
  }
  const map = header as Record<string, Object>;
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key.toLowerCase() === 'location') {
      const value = map[key];
      if (typeof value === 'string') {
        return value;
      }
      if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
        return value[0] as string;
      }
    }
  }
  return '';
}

/** HarmonyOS @kit.NetworkKit HTTP transport for subscription downloads (HTTPS-only enforced by caller). */
export class HarmonySubscriptionTransport implements HttpTransport {
  async get(url: string, timeoutMs: number, maxBytes: number): Promise<FetchResponse> {
    const request = http.createHttp();
    try {
      const options: http.HttpRequestOptions = {
        method: http.RequestMethod.GET,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
        usingCache: false,
        reuseConnections: false,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        maxLimit: maxBytes,
        maxRedirects: 0
      };
      const response = await request.request(url, options);
      const result = response.result;
      const body = result instanceof ArrayBuffer ? new Uint8Array(result) : new Uint8Array(0);
      return {
        statusCode: response.responseCode,
        location: extractLocation(response.header),
        body: body
      };
    } catch (error) {
      const code = (error as BusinessError)?.code;
      if (code === ERR_WRITE_FAILED || code === ERR_FILESIZE_EXCEEDED) {
        throw new ProfileActionError('too_large', 'response_too_large');
      }
      if (code === ERR_TOO_MANY_REDIRECTS) {
        throw new ProfileActionError('redirect_refused', 'redirect_blocked');
      }
      if (code === ERR_TIMED_OUT) {
        throw new ProfileActionError('network_error', 'timeout');
      }
      throw new ProfileActionError('network_error', 'http_client_error');
    } finally {
      request.destroy();
    }
  }
}
