import { window } from '@kit.ArkUI';
import { skipSheetSpringBack } from '../control/SheetDismiss';
import { tr } from '@proxypane/contract';
import { ProfileSnapshot } from '../control/ProfileCatalog';
import { SessionPresentation } from '../control/SessionPresentation';
import { ProfileMeta, UiProfileController } from '@proxypane/profile-store';
import { ProfileSheet, ProfileSheetKind } from '../control/ProfileSheet';
import { ThemeColors } from '../theme/ThemeTokens';
import { SheetHeader } from './SheetHeader';
import { AddProfileSheet } from './AddProfileSheet';
import { EditProfileSheet } from './EditProfileSheet';
import { ProfileInfoSheet } from './ProfileInfoSheet';
import { ProfileMoreSheet } from './ProfileMoreSheet';
import { SwitchProfileSheet } from './SwitchProfileSheet';

// All entry points share one sheet transition. Each draft stays inside ProfileSheets.
@ObservedV2
export class ProfileForms {
  prepareReopen?: (target: ProfileSheet) => boolean;
  @Trace sheet: ProfileSheet = new ProfileSheet();

  open(kind: ProfileSheetKind, id: string = ''): void {
    const target = this.sheet.open(kind, id);
    if (target === this.sheet) return;
    if (this.sheet.kind !== 'none' && !this.prepareReopen?.(target)) return;
    this.sheet = target;
  }
}

@ComponentV2
export struct ProfileSheets {
  @Env(SystemProperties.WINDOW_AVOID_AREA) avoidArea: window.UIEnvWindowAvoidAreaInfoVP;
  @Event isCurrent: () => boolean = (): boolean => true;
  @Event onDismissed: () => void = (): void => {};
  @Require @Param forms: ProfileForms;
  @Param preferType: SheetType = SheetType.BOTTOM;
  @Require @Param catalog: ProfileSnapshot;
  @Require @Param session: SessionPresentation;
  @Param controller: UiProfileController | undefined = undefined;
  @Event onCopyUrl: (url: string) => void = (): void => {};
  @Event onManage: () => void = (): void => {};

  @Local private addName: string = '';
  @Local private editName: string | undefined = undefined;
  @Local private editUrl: string | undefined = undefined;
  @Local private url: string = '';
  @Local private formError: string = '';
  @Local private generation: number = 0;
  private readonly sheetScroll: Scroller = new Scroller();
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.forms.prepareReopen = (target: ProfileSheet): boolean => {
      if (!this.isCurrent() ||
        !target.canReopen(this.catalog.writeBlocked, this.catalog.find(target.profileId) !== undefined)) return false;
      this.clearDraft();
      return true;
    };
  }

  aboutToDisappear(): void {
    this.disposed = true;
    this.forms.prepareReopen = undefined;
  }

  private target(): ProfileMeta | undefined {
    return this.catalog.find(this.forms.sheet.profileId);
  }

  private dismissed(): void {
    const sheet = this.forms.sheet;
    const cleared = sheet.dismissed();
    if (this.disposed || cleared === sheet) return;
    this.clearDraft();
    this.forms.sheet = cleared;
    this.onDismissed();
  }

  private clearDraft(): void {
    const kind = this.forms.sheet.kind;
    if (kind === 'add' || kind === 'edit') {
      this.generation += 1;
      this.formError = '';
      this.url = '';
      if (kind === 'add') {
        this.addName = '';
        this.controller?.updateAddDraft();
      } else {
        this.editName = undefined;
        this.editUrl = undefined;
        this.controller?.updateEditDraft();
      }
    }
  }

  private title(): string {
    switch (this.forms.sheet.kind) {
      case 'add': return tr('add_subscription');
      case 'switch': return tr('switch_profile');
      case 'more': return this.target()?.name ?? tr('more_actions');
      case 'edit': return this.target()?.source === 'subscription' ? tr('edit_name_and_url') : tr('rename');
      case 'info': return tr('profile_details');
      default: return '';
    }
  }

  private submitLabel(): string {
    if (this.forms.sheet.kind === 'add') return this.catalog.busy ? tr('adding') : tr('add_subscription');
    return this.catalog.busy ? tr('saving') : tr('save');
  }

  private canSubmit(): boolean {
    if (this.forms.sheet.kind === 'add') {
      return this.url.trim().length > 0;
    }
    if (this.forms.sheet.kind === 'edit') {
      const target = this.target();
      const name = (this.editName ?? target?.name ?? '').trim();
      if (!target || name.length === 0) return false;
      if (target.source === 'subscription' && target.status === 'url_unreadable') {
        return (this.editUrl ?? '').trim().length > 0;
      }
      return true;
    }
    return true;
  }

  // More opens Edit or Info in the same sheet. Keep one reactive title builder across transitions.
  @Builder
  private sheetHeader() {
    // The native sheet title needs a layout node at its root.
    Row() {
      SheetHeader({
        title: this.title(),
        cancelId: 'profile-form-cancel-btn',
        submitId: this.forms.sheet.kind === 'add' ? 'sheet-add-sub-btn' :
          (this.forms.sheet.kind === 'edit' ? 'edit-prof-save-btn' : ''),
        submitLabel: this.submitLabel(),
        submitEnabled: !this.catalog.writeBlocked && this.canSubmit(),
        busy: this.catalog.busy,
        onCancel: (): void => { this.forms.sheet = this.forms.sheet.close(); },
        onSubmit: (): void => {
          if (this.forms.sheet.kind === 'add') this.submitAdd();
          else this.submitEdit();
        }
      })
    }
    .width('100%')
  }

  private subscriptionForm(): boolean {
    return this.forms.sheet.kind === 'add' ||
      (this.forms.sheet.kind === 'edit' && this.target()?.source === 'subscription');
  }

  private keyboardInset(): number {
    return this.avoidArea?.keyboard.bottomRect.height ?? 0;
  }

  private bodyHeight(): Length | undefined {
    if (!this.subscriptionForm()) return undefined;
    if (this.preferType === SheetType.CENTER) return '100%';
    // Use the space left below the title even when a short window caps the sheet height.
    return `calc(100% - ${this.keyboardInset()}vp)`;
  }

  private options(): SheetOptions {
    let height: SheetSize | number = SheetSize.FIT_CONTENT;
    let avoidMode = SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE;
    if (this.subscriptionForm()) {
      const centered = this.preferType === SheetType.CENTER;
      // Move the bottom sheet as a unit. Native resizing on top of the inset clips the fields mid-transition.
      height = centered ? 320 : 288 + this.keyboardInset();
      avoidMode = centered ? SheetKeyboardAvoidMode.RESIZE_ONLY : SheetKeyboardAvoidMode.NONE;
    }
    return {
      title: (): void => { this.sheetHeader(); },
      height: height,
      preferType: this.preferType,
      detents: [height],
      dragBar: true,
      showClose: false,
      keyboardAvoidMode: avoidMode,
      backgroundColor: this.forms.sheet.kind === 'switch' ? ThemeColors.bgCard : ThemeColors.bgCanvas,
      onWillSpringBackWhenDismiss: skipSheetSpringBack,
      onWillDismiss: (): void => {
        // A catalog update can re-evaluate bindSheet before the exit animation ends.
        this.forms.sheet = this.forms.sheet.close();
      },
      onDisappear: (): void => { this.dismissed(); }
    };
  }

  // Keep the correction and URL together. The URL is first on Add and last on Edit.
  private revealUrl(sheet: ProfileSheet): void {
    if (this.subscriptionForm()) this.sheetScroll.scrollEdge(sheet.kind === 'add' ? Edge.Top : Edge.Bottom);
  }

  // close() hides the form before reopening or final dismissal invalidates its draft revision.
  private showInline(sheet: ProfileSheet, message: string): boolean {
    if (this.disposed || this.forms.sheet !== sheet) return false;
    this.formError = message;
    this.revealUrl(sheet);
    return true;
  }

  private submitAdd(): void {
    const sheet = this.forms.sheet;
    if (!sheet.visible('add') || this.catalog.writeBlocked) return;
    this.generation += 1;
    this.formError = '';
    this.controller?.submitAddSubscription(this.addName, this.url, (): void => {
      if (!this.disposed && this.forms.sheet === sheet) this.forms.sheet = sheet.close();
    }, (message: string): boolean => this.showInline(sheet, message));
  }

  private submitEdit(): void {
    const target = this.target();
    const sheet = this.forms.sheet;
    if (!sheet.visible('edit') || !target || this.catalog.writeBlocked) return;
    this.generation += 1;
    this.formError = '';
    this.controller?.runSaveEdit(target.id, this.editName ?? target.name, this.editUrl ?? '', (): void => {
      if (!this.disposed && this.forms.sheet === sheet) this.forms.sheet = sheet.close();
    }, (message: string): boolean => this.showInline(sheet, message));
  }

  @Builder
  private addContent() {
    AddProfileSheet({
      subName: this.addName,
      subUrl: this.url,
      profileBusy: this.catalog.busy,
      sheetGen: this.generation,
      isCurrentDraft: (generation: number): boolean => !this.disposed && generation === this.generation &&
        this.forms.sheet.visible('add'),
      error: this.formError,
      onNameChange: (value: string): void => {
        if (!this.forms.sheet.visible('add') || value === this.addName) return;
        this.addName = value;
        this.formError = '';
        this.controller?.updateAddDraft();
      },
      onUrlFocus: (): void => { this.revealUrl(this.forms.sheet); },
      onUrlChange: (value: string): void => {
        if (!this.forms.sheet.visible('add') || value === this.url) return;
        this.url = value;
        this.formError = '';
        this.controller?.updateAddDraft();
      },
      onError: (message: string): void => {
        if (this.forms.sheet.visible('add')) this.showInline(this.forms.sheet, message);
      }
    })
  }

  @Builder
  private editContent() {
    EditProfileSheet({
      profile: this.target(),
      draftName: this.editName ?? this.target()?.name ?? '',
      draftUrl: this.editUrl ?? this.controller?.subscriptionUrl(this.target()?.id ?? '') ?? '',
      busy: this.catalog.busy,
      sheetGen: this.generation,
      isCurrentDraft: (generation: number): boolean => !this.disposed && generation === this.generation &&
        this.forms.sheet.visible('edit') && this.target() !== undefined,
      error: this.formError,
      onNameChange: (value: string): void => {
        if (!this.forms.sheet.visible('edit') || value === (this.editName ?? this.target()?.name)) return;
        this.editName = value;
        this.formError = '';
        this.controller?.updateEditDraft();
      },
      onUrlFocus: (): void => { this.revealUrl(this.forms.sheet); },
      onUrlChange: (value: string): void => {
        if (!this.forms.sheet.visible('edit') ||
          value === (this.editUrl ?? this.controller?.subscriptionUrl(this.target()?.id ?? '') ?? '')) return;
        this.editUrl = value;
        this.formError = '';
        this.controller?.updateEditDraft();
      },
      onError: (message: string): void => {
        if (this.forms.sheet.visible('edit')) this.showInline(this.forms.sheet, message);
      }
    })
  }

  @Builder
  private switchContent() {
    SwitchProfileSheet({
      catalog: this.catalog,
      session: this.session,
      onSelectProfile: (id: string): void => {
        if (!this.forms.sheet.visible('switch') || this.catalog.writeBlocked) return;
        this.forms.sheet = this.forms.sheet.close();
        if (this.session.canSelectProfile(id, this.catalog)) {
          this.controller?.runSelect(id);
        }
      },
      onManageProfiles: (): void => {
        if (!this.forms.sheet.visible('switch')) return;
        this.forms.sheet = this.forms.sheet.close();
        this.onManage();
      }
    })
  }

  private moreAction(action: (id: string) => void): void {
    if (!this.forms.sheet.visible('more') || this.catalog.writeBlocked) return;
    const target = this.target();
    this.forms.sheet = this.forms.sheet.close();
    if (target) action(target.id);
  }

  @Builder
  private moreContent() {
    ProfileMoreSheet({
      profile: this.target(),
      writeBlocked: this.catalog.writeBlocked,
      onEdit: (): void => { this.forms.sheet = this.forms.sheet.followUp('edit', this.target() !== undefined); },
      onShowInfo: (): void => { this.forms.sheet = this.forms.sheet.followUp('info', this.target() !== undefined); },
      onReimportLocal: (): void => { this.moreAction((id: string): void => this.controller?.replaceLocal(id)); },
      onAskDelete: (): void => { this.moreAction((id: string): void => this.controller?.askDelete(id)); }
    })
  }

  @Builder
  private sheetContent() {
    Scroll(this.sheetScroll) {
      Column() {
        if (this.forms.sheet.kind === 'more') {
          this.moreContent()
        } else if (this.forms.sheet.kind === 'edit') {
          this.editContent()
        } else if (this.forms.sheet.kind === 'info') {
          ProfileInfoSheet({ profile: this.target(), onCopyUrl: this.onCopyUrl,
            notice: this.session.profileNotice(this.forms.sheet.profileId, this.catalog),
            subscriptionUrl: this.controller?.subscriptionUrl(this.target()?.id ?? '') ?? '' })
        } else if (this.forms.sheet.kind === 'add') {
          this.addContent()
        } else if (this.forms.sheet.kind === 'switch') {
          this.switchContent()
        }
      }
      .width('100%')
    }
    .width('100%')
    .height(this.bodyHeight())
    .align(this.subscriptionForm() && this.preferType === SheetType.BOTTOM ? Alignment.Top : Alignment.Center)
    .scrollBar(this.subscriptionForm() ? BarState.Auto : BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    // A fling back to the first field must not continue as a drag on the sheet.
    .nestedScroll({
      scrollForward: this.subscriptionForm() ? NestedScrollMode.SELF_ONLY : NestedScrollMode.PARENT_FIRST,
      scrollBackward: this.subscriptionForm() ? NestedScrollMode.SELF_ONLY : NestedScrollMode.SELF_FIRST
    })
  }

  build() {
    Column()
      .height(0)
      .bindSheet(this.forms.sheet.presented(), this.sheetContent(), this.options())
  }
}
