import { SessionCoordinator } from '@proxypane/vpn';
import { Cancellation, SessionDriver } from '@proxypane/contract';

class CompileDriver implements SessionDriver {
  async start(profileRef: string, cancellation: Cancellation): Promise<void> {
    await cancellation.whenCancelled;
  }
  async release(): Promise<void> {}
}

@Entry
@Component
struct Index {
  private coordinator: SessionCoordinator = new SessionCoordinator(new CompileDriver());
  @State stateText: string = 'compile harness';

  build() {
    Column() {
      Text(this.stateText)
      Button('Start').onClick(() => {
        this.stateText = this.coordinator.start('compile', 'fixture').state;
      })
      Button('Stop').onClick(async () => {
        this.stateText = (await this.coordinator.stop()).state;
      })
    }
  }
}
