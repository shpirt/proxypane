import { pasteboard } from '@kit.BasicServicesKit';

const READ_FAILED = '未能读取剪贴板，请长按输入框手动粘贴';

/** One per sheet. Typing, leaving, or a newer click (including denial) supersedes a pending read. */
export class SubscriptionPaste {
  private sequence: number = 0;

  invalidate(): void {
    this.sequence += 1;
  }

  async read(authorized: boolean, isCurrent: () => boolean, onUrl: (text: string) => void,
    onError: (message: string) => void): Promise<void> {
    const sequence = ++this.sequence;
    if (!authorized) {
      onError(READ_FAILED);
      return;
    }
    let text: string;
    try {
      // Start the read in the successful PasteButton callback, before yielding.
      const data = await pasteboard.getSystemPasteboard().getData();
      if (sequence !== this.sequence || !isCurrent()) return;
      text = data.getPrimaryText().trim();
    } catch (_error) {
      if (sequence === this.sequence && isCurrent()) onError(READ_FAILED);
      return;
    }
    if (text.length === 0) {
      onError('剪贴板中没有文本内容');
      return;
    }
    onUrl(text);
    onError('');
  }
}
