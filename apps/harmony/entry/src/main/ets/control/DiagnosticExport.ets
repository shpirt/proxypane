import { common } from '@kit.AbilityKit';
import { zlib } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { appLog } from '@proxypane/vpn/HarmonyLog';
import { tr, buildDiagnosticFiles, DiagnosticContext, DiagnosticFiles, UiLogState, utf8Length } from '@proxypane/contract';
import { readLifecycleLog } from './LifecycleLog';

interface ExportFeedback {
  setBusy: (busy: boolean) => void;
  notify: (message: string) => void;
}

// Opening the system picker can background
// the ability, so only destruction of the entry page detaches its callbacks.
export class DiagnosticExporter {
  private busy: boolean = false;
  private feedback: ExportFeedback | undefined;

  constructor(feedback: ExportFeedback) {
    this.feedback = feedback;
  }

  dispose(): void {
    this.feedback = undefined;
  }

  async run(context: common.UIAbilityContext | undefined, input: DiagnosticContext, readLogs: () => Promise<UiLogState>): Promise<void> {
    if (this.busy || !this.feedback) return;
    if (!context) {
      this.feedback.notify(tr('could_not_open_file_picker'));
      return;
    }
    this.busy = true;
    try {
      this.feedback.setBusy(true);
      const logs = await readLogs();
      if (!this.feedback) return;
      const files = buildDiagnosticFiles(input, logs, readLifecycleLog(context.filesDir));
      if (await saveDiagnosticArchive(context, files, (): boolean => this.feedback !== undefined)) {
        this.feedback?.notify(tr(logs.failed ? 'diagnostics_saved_logs_incomplete' : 'diagnostics_saved'));
      }
    } catch (_error) {
      this.feedback?.notify(tr('could_not_export_diagnostics'));
    } finally {
      this.busy = false;
      this.feedback?.setBusy(false);
    }
  }
}

async function writeText(path: string, text: string): Promise<void> {
  const file = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
  try {
    if (await fileIo.write(file.fd, text) !== utf8Length(text)) {
      throw new Error('incomplete_diagnostic_write');
    }
  } finally {
    await fileIo.close(file);
  }
}

export async function saveDiagnosticArchive(context: common.UIAbilityContext, files: DiagnosticFiles,
  isActive: () => boolean): Promise<boolean> {
  const dir = await fileIo.mkdtemp(context.tempDir + '/diagnostic-XXXXXX');
  try {
    const summary = dir + '/summary.txt';
    const kernel = dir + '/kernel.log';
    const process = dir + '/process.log';
    const archive = dir + '/diagnostic.zip';
    await writeText(summary, files.summary);
    await writeText(kernel, files.kernel);
    await writeText(process, files.process);
    await zlib.compressFiles([summary, kernel, process], archive, {});
    if (!isActive()) return false;

    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '');
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = ['ProxyPane-' + stamp + 'Z.zip'];
    const uris = await new picker.DocumentViewPicker(context).save(options);
    if (uris.length === 0 || !isActive()) return false;
    if (uris.length !== 1 || !uris[0].startsWith('file://')) {
      throw new Error('invalid_diagnostic_destination');
    }
    const target = await fileIo.open(uris[0], fileIo.OpenMode.WRITE_ONLY);
    try {
      await fileIo.copyFile(archive, target.fd);
    } finally {
      await fileIo.close(target);
    }
    return true;
  } finally {
    try {
      await fileIo.rmdir(dir);
    } catch (_error) {
      appLog.warn('Unable to remove temporary diagnostic files');
    }
  }
}
