import { uiSignals } from './UiSignals';
// Copied into the disposable test build only. Never delay an unarmed operation.
export async function hold(operation: string): Promise<void> {
  const barrier = uiSignals().barrier(operation);
  if (!barrier.armed) return;
  barrier.entered = true;
  const deadline = Date.now() + 12000;
  while (barrier.armed) {
    if (Date.now() > deadline) {
      barrier.expired = true;
      throw new Error('Test barrier timeout');
    }
    await new Promise<void>((resolve) => { setTimeout(resolve, 40); });
  }
}
