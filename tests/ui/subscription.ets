import { hold } from './UITestHold';
import { uiSignals } from './UiSignals';
import { util } from '@kit.ArkTS';
import { FetchResponse, HttpTransport } from '@proxypane/profile-store';

// Installed only in the isolated latency build. No network fallback.
export class UITestSubscription implements HttpTransport {
  async get(url: string): Promise<FetchResponse> {
    if (url !== 'https://profile.invalid/ui-b' && url !== 'https://profile.invalid/ui-b/second') throw new Error('Unexpected subscription');
    await hold('ui-refresh');
    const selection = url.endsWith('/second') ? '' : '"network_type":["cellular"],';
    const body = '{"dns":{"servers":[{"type":"udp","tag":"bootstrap","server":"192.0.2.53"}]},' +
      '"outbounds":[{"type":"socks","tag":"Atlas",' + selection + '"server":"192.0.2.1","server_port":1080}],' +
      '"route":{"rules":[],"final":"Atlas"}}';
    return {
      statusCode: uiSignals().failSubscriptionB && url === 'https://profile.invalid/ui-b' ? 503 : 200,
      body: new util.TextEncoder().encodeInto(body),
      userInfoHeader: 'upload=0; download=456; total=789',
      location: '',
      contentDisposition: ''
    };
  }
}
