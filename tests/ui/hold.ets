// Copied into the disposable test build only. Never delay an unarmed operation.
export async function hold(operation: string): Promise<void> {
  if (!AppStorage.get<boolean>(operation)) return;
  AppStorage.setOrCreate(operation + '-entered', true);
  const deadline = Date.now() + 12000;
  while (AppStorage.get<boolean>(operation)) {
    if (Date.now() > deadline) {
      AppStorage.setOrCreate(operation + '-expired', true);
      throw new Error('Test barrier timeout');
    }
    await new Promise<void>((resolve) => { setTimeout(resolve, 40); });
  }
}
