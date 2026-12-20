import { ServiceSnapshot } from './ControlProtocol';
import { OnlineSelectionIdentity } from './NodeSelection';
import { permitsFallback, PolicyDecision } from './PolicyDecision';
import { UiSessionClientLike } from './SessionLifecycle';

export interface PolicyOwner extends OnlineSelectionIdentity {
  attempt: number;
  epoch: string;
  runningRef: string;
}

// An earlier state event may already name the requested operation. A picker
// change alone cannot undo a successful reload of the captured revision.
export function confirmReload(
  reply: ServiceSnapshot, op: string, ref: string, observedOp: string,
  observedRef: string | undefined, original: boolean
): 'accepted' | 'stale' | 'invalid' {
  if (observedOp === op) {
    if (observedRef && observedRef !== ref) return 'stale';
  } else if (!original) {
    return 'stale';
  }
  if ((reply.profileRef && reply.profileRef !== ref) || reply.phase !== 'session' ||
    reply.session.operationId !== op || reply.session.state !== 'Connected' || reply.session.error !== 'none') {
    return 'invalid';
  }
  return 'accepted';
}

interface HotResult {
  outcome: 'applied' | 'failed' | 'fallback';
  memberApplied: boolean;
  code: string;
}

// The member and mode are separate writes. Only the original session may
// receive the second RPC. The caller rechecks ownership before publication.
export async function executeHotChange(
  client: UiSessionClientLike, decision: PolicyDecision, group: string, current: () => boolean
): Promise<HotResult | undefined> {
  let memberApplied = false;
  try {
    if (decision.selectMember) {
      await client.selectNode(group, decision.policy.globalOutbound);
      memberApplied = true;
    }
    if (decision.changeMode) {
      if (!current()) return undefined;
      await client.setMode(decision.policy.routingMode);
    }
    return { outcome: 'applied', memberApplied, code: '' };
  } catch (error) {
    const code = (error as Error)?.message ?? 'mode_set_failed';
    return { outcome: permitsFallback('hot', code) ? 'fallback' : 'failed', memberApplied, code };
  }
}
