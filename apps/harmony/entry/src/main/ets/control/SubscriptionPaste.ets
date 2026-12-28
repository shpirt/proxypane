import { tr } from '@proxypane/contract';
import { pasteboard } from '@kit.BasicServicesKit';


export async function copySubscriptionUrl(url: string): Promise<string> {
  if (!url) return '';
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
    const property = data.getProperty();
    property.shareOption = pasteboard.ShareOption.LOCALDEVICE;
    data.setProperty(property);
    await pasteboard.getSystemPasteboard().setData(data);
    return tr('copied');
  } catch (_error) {
    return tr('copy_failed', [tr('subscription_url')]);
  }
}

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
      onError(tr('clipboard_read_failed'));
      return;
    }
    let text: string;
    try {
      // Start the read in the successful PasteButton callback, before yielding.
      const data = await pasteboard.getSystemPasteboard().getData();
      if (sequence !== this.sequence || !isCurrent()) return;
      text = data.getPrimaryText().trim();
    } catch (_error) {
      if (sequence === this.sequence && isCurrent()) onError(tr('clipboard_read_failed'));
      return;
    }
    if (text.length === 0) {
      onError(tr('no_text_on_clipboard'));
      return;
    }
    onUrl(text);
    onError('');
  }
}
