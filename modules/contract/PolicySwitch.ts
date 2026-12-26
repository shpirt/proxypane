import { ServiceSnapshot } from './ControlProtocol';

// A controlled replacement needs both the start reply and a matching live session.
export class PolicySwitch {
  private observeStart: ((snapshot: ServiceSnapshot) => void) | undefined;
  private abortStart: (() => void) | undefined;

  observe(snapshot: ServiceSnapshot): void { this.observeStart?.(snapshot); }
  interrupt(): void { this.abortStart?.(); }

  // Arm the observer before sending; a terminal event can arrive before the reply.
  // A Starting acknowledgement is admission, not evidence of a working replacement.
  async confirmStart(op: string, send: () => Promise<ServiceSnapshot>, deadlineMs: number, ref?: string): Promise<boolean> {
    if (this.observeStart !== undefined) { return false; }
    return new Promise<boolean>((resolve: (ok: boolean) => void): void => {
      let done = false;
      let accepted = false;
      let connected = false;
      const finish = (ok: boolean): void => {
        if (done) { return; }
        done = true;
        clearTimeout(timer);
        this.observeStart = undefined;
        this.abortStart = undefined;
        resolve(ok);
      };
      const timer = setTimeout((): void => finish(false), deadlineMs);
      const observe = (snapshot: ServiceSnapshot, isAck: boolean): void => {
        if (done) { return; }
        if (snapshot.session.operationId !== op) {
          if (isAck) { finish(false); }
          return;
        }
        const state = snapshot.session.state;
        if ((ref !== undefined && snapshot.profileRef !== ref) ||
          snapshot.phase !== 'session' || snapshot.session.error !== 'none' ||
          (state !== 'Connected' && state !== 'Starting')) {
          finish(false);
          return;
        }
        if (isAck) { accepted = true; }
        // The admission reply can describe Starting even after a newer state event.
        if (!isAck || state === 'Connected') { connected = state === 'Connected'; }
        if (accepted && connected) { finish(true); }
      };
      this.observeStart = (snapshot: ServiceSnapshot): void => observe(snapshot, false);
      this.abortStart = (): void => finish(false);
      try {
        send().then((ack: ServiceSnapshot): void => observe(ack, true)).catch((): void => finish(false));
      } catch (_error) {
        finish(false);
      }
    });
  }
}
