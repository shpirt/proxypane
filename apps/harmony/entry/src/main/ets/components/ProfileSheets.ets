import { SheetRequests } from '../control/SheetRequests';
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
  readonly requests: SheetRequests<ProfileSheet> = new SheetRequests<ProfileSheet>();
  @Trace sheet: ProfileSheet = new ProfileSheet();

  open(kind: ProfileSheetKind, id: string = ''): void {
    const target = new ProfileSheet().open(kind, id);
    if (!target.presented()) return;
    if (this.requests.openNow(target, this.sheet.kind !== 'none', this.sheet.presented())) {
      this.sheet = target;
    }
  }
}

@ComponentV2
export struct ProfileSheets {
  @Event isCurrent: () => boolean = (): boolean => true;
  @Event onDismissed: () => void = (): void => {};
  @Require @Param forms: ProfileForms;
  @Param preferType: SheetType = SheetType.BOTTOM;
  @Require @Param catalog: ProfileSnapshot;
  @Require @Param session: SessionPresentation;
  @Param controller: UiProfileController | undefined = undefined;
  @Event onManage: () => void = (): void => {};

  @Local private addName: string = '';
  @Local private editName: string | undefined = undefined;
  @Local private editUrl: string | undefined = undefined;
  @Local private url: string = '';
  @Local private formError: string = '';
  @Local private generation: number = 0;
  private disposed: boolean = false;

  aboutToDisappear(): void {
    this.disposed = true;
    this.forms.requests.take();
  }

  private target(): ProfileMeta | undefined {
    return this.catalog.find(this.forms.sheet.profileId);
  }

  private dismissed(): void {
    const sheet = this.forms.sheet;
    const cleared = sheet.dismissed();
    if (this.disposed || cleared === sheet) return;
    const kind = sheet.kind;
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
    const next = this.forms.requests.take();
    this.forms.sheet = next && this.isCurrent() &&
      next.canReopen(this.catalog.writeBlocked, this.catalog.find(next.profileId) !== undefined) ? next : cleared;
    this.onDismissed();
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

  private options(): SheetOptions {
    return {
      title: (): void => { this.sheetHeader(); },
      height: SheetSize.FIT_CONTENT,
      preferType: this.preferType,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: false,
      keyboardAvoidMode: SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE,
      backgroundColor: this.forms.sheet.kind === 'switch' ? ThemeColors.bgCard : ThemeColors.bgCanvas,
      onWillDismiss: (action: DismissSheetAction): void => {
        // A catalog update can re-evaluate bindSheet before the exit animation ends.
        this.forms.sheet = this.forms.sheet.close();
        action.dismiss();
      },
      onDisappear: (): void => { this.dismissed(); }
    };
  }

  private submitAdd(): void {
    if (!this.forms.sheet.visible('add') || this.catalog.writeBlocked) return;
    this.generation += 1;
    this.formError = '';
    this.controller?.submitAddSubscription(this.addName, this.url, (): void => {
      if (this.disposed || !this.forms.sheet.visible('add')) return;
      this.addName = '';
      this.url = '';
      this.forms.sheet = this.forms.sheet.close();
    }, (message: string): void => {
      if (!this.disposed && this.forms.sheet.visible('add')) this.formError = message;
    });
  }

  private submitEdit(): void {
    const target = this.target();
    if (!this.forms.sheet.visible('edit') || !target || this.catalog.writeBlocked) return;
    this.generation += 1;
    this.formError = '';
    this.controller?.runSaveEdit(target.id, this.editName ?? target.name, this.editUrl ?? '', (): void => {
      if (this.disposed || !this.forms.sheet.visible('edit') || this.forms.sheet.profileId !== target.id) return;
      this.forms.sheet = this.forms.sheet.close();
    }, (message: string): void => {
      if (!this.disposed && this.forms.sheet.visible('edit') && this.forms.sheet.profileId === target.id) {
        this.formError = message;
      }
    });
  }

  @Builder
  private addContent() {
    AddProfileSheet({
      subName: this.addName,
      subUrl: this.url,
      profileBusy: this.catalog.busy,
      sheetGen: this.generation,
      error: this.formError,
      onNameChange: (value: string): void => {
        if (!this.forms.sheet.visible('add') || value === this.addName) return;
        this.addName = value;
        this.formError = '';
        this.controller?.updateAddDraft();
      },
      onUrlChange: (value: string): void => {
        if (!this.forms.sheet.visible('add') || value === this.url) return;
        this.url = value;
        this.formError = '';
        this.controller?.updateAddDraft();
      },
      onError: (message: string): void => {
        if (!this.disposed && this.forms.sheet.visible('add')) this.formError = message;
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
      error: this.formError,
      onNameChange: (value: string): void => {
        if (!this.forms.sheet.visible('edit') || value === (this.editName ?? this.target()?.name)) return;
        this.editName = value;
        this.formError = '';
        this.controller?.updateEditDraft();
      },
      onUrlChange: (value: string): void => {
        if (!this.forms.sheet.visible('edit') ||
          value === (this.editUrl ?? this.controller?.subscriptionUrl(this.target()?.id ?? '') ?? '')) return;
        this.editUrl = value;
        this.formError = '';
        this.controller?.updateEditDraft();
      },
      onError: (message: string): void => {
        if (!this.disposed && this.forms.sheet.visible('edit')) this.formError = message;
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
    Scroll() {
      Column() {
        if (this.forms.sheet.kind === 'more') {
          this.moreContent()
        } else if (this.forms.sheet.kind === 'edit') {
          this.editContent()
        } else if (this.forms.sheet.kind === 'info') {
          ProfileInfoSheet({ profile: this.target(),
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
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .nestedScroll({
      scrollForward: NestedScrollMode.PARENT_FIRST,
      scrollBackward: NestedScrollMode.SELF_FIRST
    })
  }

  build() {
    Column()
      .height(0)
      .bindSheet(this.forms.sheet.presented(), this.sheetContent(), this.options())
  }
}
