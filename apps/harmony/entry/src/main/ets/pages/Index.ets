import bridge from 'libproxypane.so';

interface CoreInfo {
  version: number;
  coreId: string;
  familyId: string;
  abi: string;
  linked: boolean;
}

// Validates the bridge's bounded JSON; anything unexpected is shown as unknown, never as a core.
function readCoreInfo(): string {
  try {
    const value = JSON.parse(bridge.coreInfo()) as CoreInfo;
    if (value.version !== 1 || typeof value.coreId !== 'string' || typeof value.linked !== 'boolean') {
      return 'Core: unknown (unexpected bridge response)';
    }
    return `Core: ${value.coreId} (${value.familyId}, ABI ${value.abi}, linked ${value.linked})`;
  } catch (error) {
    return 'Core: unavailable (' + ((error as Error)?.message ?? 'bridge error') + ')';
  }
}

@Entry
@Component
struct Index {
  @State coreText: string = readCoreInfo();

  build() {
    Column({ space: 12 }) {
      Text('ProxyPane')
        .fontSize($r('app.float.page_text_font_size'))
        .fontWeight(FontWeight.Bold)
      Text(this.coreText)
        .id('core-info')
        .fontSize(14)
    }
    .height('100%')
    .width('100%')
    .justifyContent(FlexAlign.Center)
  }
}
