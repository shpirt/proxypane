// One immediate verification on return, then one silence deadline per activity.
// The coordinator supplies live eligibility so a timer cannot outlive its session.
export class ForegroundProbe {
  private visible: boolean = false;
  private timer: number | undefined = undefined;
  private readonly silenceMs: number;
  private readonly eligible: () => boolean;
  private readonly probe: () => void;

  constructor(silenceMs: number, eligible: () => boolean, probe: () => void) {
    this.silenceMs = silenceMs;
    this.eligible = eligible;
    this.probe = probe;
  }

  resume(): void {
    this.visible = true;
    this.probe();
    this.arm();
  }

  pause(): void {
    this.visible = false;
    this.clear();
  }

  clear(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  arm(): void {
    this.clear();
    if (!this.visible || this.silenceMs <= 0 || !this.eligible()) return;
    this.timer = setTimeout((): void => {
      this.timer = undefined;
      if (this.visible && this.eligible()) this.probe();
    }, this.silenceMs);
  }
}
