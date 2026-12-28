// Keep only the newest opening intent while the old sheet still owns its content.
// The owner drains this slot after cleanup, or cancels it when leaving the page.
export class SheetRequests<T> {
  private pending?: T;

  openNow(target: T, occupied: boolean, shown: boolean): boolean {
    if (!occupied) return true;
    if (!shown) this.pending = target;
    return false;
  }

  take(): T | undefined {
    const target = this.pending;
    this.pending = undefined;
    return target;
  }
}

export function skipSheetSpringBack(): void {
  // ArkUI springs back before onWillDismiss if this hook is absent.
  // Sheets that always accept dismissal leave the gesture at its release position.
}
