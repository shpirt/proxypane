import { TrafficSnapshot } from './ControlProtocol';
import { formatByteCount, formatByteRate, formatDuration } from './UiFormat';

export interface SessionTraffic {
  uptimeText: string;
  trafficAvailable: boolean;
  rxTotalText: string;
  txTotalText: string;
  rxRateText: string;
  txRateText: string;
  trafficText: string;
}

// Missing counters need not discard the last diagnostic sample or the session clock.
export function emptyTraffic(trafficText: string = 'Traffic: idle', uptimeText: string = '00:00:00'): SessionTraffic {
  return {
    uptimeText: uptimeText,
    trafficAvailable: false,
    rxTotalText: '—',
    txTotalText: '—',
    rxRateText: '—',
    txRateText: '—',
    trafficText: trafficText
  };
}

export function presentTraffic(traffic: TrafficSnapshot): SessionTraffic {
  const uptime = formatDuration(traffic.uptimeMs);
  const seconds = Math.floor(traffic.uptimeMs / 1000);
  if (!traffic.available) {
    return emptyTraffic(`Traffic: unavailable (uptime ${seconds}s)`, uptime);
  }
  return {
    uptimeText: uptime,
    trafficAvailable: true,
    rxTotalText: formatByteCount(traffic.rxBytes),
    txTotalText: formatByteCount(traffic.txBytes),
    rxRateText: formatByteRate(traffic.rxRateBps),
    txRateText: formatByteRate(traffic.txRateBps),
    trafficText: `Traffic: rx=${traffic.rxBytes}B (${traffic.rxRateBps} B/s) ` +
      `tx=${traffic.txBytes}B (${traffic.txRateBps} B/s) uptime=${seconds}s`
  };
}
