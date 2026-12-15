import { tr } from '@proxypane/contract';
import { ProfileCatalog } from '../control/ProfileCatalog';
import { ProfileMeta, UiProfileController } from '@proxypane/profile-store';
import { ProfileSheet, ProfileSheetKind } from '../control/ProfileSheet';
import { ThemeColors, ThemeSpacing } from '../theme/ThemeTokens';
import { ToolbarAction } from './ToolbarAction';
import { AddProfileSheet } from './AddProfileSheet';
import { EditProfileSheet } from './EditProfileSheet';
import { ProfileInfoSheet } from './ProfileInfoSheet';
import { ProfileMoreSheet } from './ProfileMoreSheet';
import { SwitchProfileSheet } from './SwitchProfileSheet';

// All entry points share one sheet transition. Each draft stays inside ProfileSheets.
@Observed
export class ProfileForms {
  sheet: ProfileSheet = new ProfileSheet();

  open(kind: ProfileSheetKind, id: string = ''): void {
    this.sheet = this.sheet.open(kind, id);
  }
}

@Component
export struct ProfileSheets {
  onDismissed: () => void = (): void => {};
  @ObjectLink forms: ProfileForms;
  @Prop preferType: SheetType = SheetType.BOTTOM;
  @ObjectLink catalog: ProfileCatalog;
  @Prop runningProfileId: string = '';
  @Prop sessionActive: boolean = false;
  controller: UiProfileController | undefined = undefined;
  onManage: () => void = (): void => {};

  @State private addName: string = '';
  @State private editName: string | undefined = undefined;
  @State private editUrl: string | undefined = undefined;
  @State private url: string = '';
  @State private generation: number = 0;
  private disposed: boolean = false;

  aboutToDisappear(): void {
    this.disposed = true;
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
      this.url = '';
      if (kind === 'add') {
        this.controller?.updateAddDraft();
      } else {
        this.editName = undefined;
        this.editUrl = undefined;
        this.controller?.updateEditDraft();
      }
    }
    this.forms.sheet = cleared;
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

  @Builder
  private closeButton() {
    Row() {
      ToolbarAction({ icon: $r('sys.symbol.xmark') })
    }
    .id('profile-form-cancel-btn')
    .focusable(true)
    .accessibilityText(tr('cancel'))
    .onClick((): void => { this.forms.sheet = this.forms.sheet.close(); })
  }

  @Builder
  private submitButton() {
    Row() {
      if (this.catalog.busy) {
        LoadingProgress().width(22).height(22).color(ThemeColors.accentText)
      } else {
        ToolbarAction({ icon: $r('sys.symbol.checkmark'), primary: true })
      }
    }
    .id(this.forms.sheet.kind === 'add' ? 'sheet-add-sub-btn' : 'edit-prof-save-btn')
    .width(ThemeSpacing.touchMinHeight)
    .height(ThemeSpacing.touchMinHeight)
    .justifyContent(FlexAlign.Center)
    .focusable(true)
    .enabled(!this.catalog.busy)
    .accessibilityText(this.submitLabel())
    .bindTips(this.submitLabel())
    .onClick((): void => {
      if (this.forms.sheet.kind === 'add') this.submitAdd();
      else this.submitEdit();
    })
  }

  private isForm(): boolean {
    return this.forms.sheet.kind === 'add' || this.forms.sheet.kind === 'edit';
  }

  // More opens Edit or Info in the same sheet. Keep one reactive title builder across transitions.
  @Builder
  private sheetHeader() {
    Row({ space: 12 }) {
      if (this.isForm()) {
        this.closeButton()
      }
      Text(this.title())
        .fontSize(18)
        .fontWeight(FontWeight.Bold)
        .fontColor(ThemeColors.textPrimary)
        .textAlign(this.isForm() ? TextAlign.Center : TextAlign.Start)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      if (this.isForm()) {
        this.submitButton()
      } else {
        this.closeButton()
      }
    }
    .width('100%')
    .padding({ left: this.isForm() ? 13 : 16, right: 13, top: 10, bottom: 6 })
  }

  private options(): SheetOptions {
    return {
      title: this.sheetHeader.bind(this),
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
    if (!this.forms.sheet.visible('add') || this.catalog.busy) return;
    this.generation += 1;
    this.controller?.submitAddSubscription(this.addName, this.url, (): void => {
      if (this.disposed || !this.forms.sheet.visible('add')) return;
      this.addName = '';
      this.url = '';
      this.forms.sheet = this.forms.sheet.close();
    });
  }

  private submitEdit(): void {
    const target = this.target();
    if (!this.forms.sheet.visible('edit') || !target || this.catalog.busy) return;
    this.generation += 1;
    this.controller?.runSaveEdit(target.id, this.editName ?? target.name, this.editUrl ?? '', (): void => {
      if (this.disposed || !this.forms.sheet.visible('edit') || this.forms.sheet.profileId !== target.id) return;
      this.forms.sheet = this.forms.sheet.close();
    });
  }

  @Builder
  private addContent() {
    AddProfileSheet({
      subName: this.addName,
      subUrl: this.url,
      profileBusy: this.catalog.busy,
      sheetGen: this.generation,
      onNameChange: (value: string): void => {
        if (!this.forms.sheet.visible('add') || value === this.addName) return;
        this.addName = value;
        this.controller?.updateAddDraft();
      },
      onUrlChange: (value: string): void => {
        if (!this.forms.sheet.visible('add') || value === this.url) return;
        this.url = value;
        this.controller?.updateAddDraft();
      },
      onError: (message: string): void => {
        if (this.forms.sheet.visible('add')) this.controller?.updateAddDraft(message);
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
      onNameChange: (value: string): void => {
        if (!this.forms.sheet.visible('edit') || value === (this.editName ?? this.target()?.name)) return;
        this.editName = value;
        this.controller?.updateEditDraft();
      },
      onUrlChange: (value: string): void => {
        if (!this.forms.sheet.visible('edit') ||
          value === (this.editUrl ?? this.controller?.subscriptionUrl(this.target()?.id ?? '') ?? '')) return;
        this.editUrl = value;
        this.controller?.updateEditDraft();
      },
      onError: (message: string): void => {
        if (this.forms.sheet.visible('edit')) this.controller?.updateEditDraft(message);
      }
    })
  }

  @Builder
  private switchContent() {
    SwitchProfileSheet({
      profiles: this.catalog.profiles,
      selectedProfileId: this.catalog.selectedProfileId,
      runningProfileId: this.runningProfileId,
      sessionActive: this.sessionActive,
      busy: this.catalog.busy,
      onSelectProfile: (id: string): void => {
        if (!this.forms.sheet.visible('switch')) return;
        this.forms.sheet = this.forms.sheet.close();
        if (id !== this.catalog.selectedProfileId) this.controller?.runSelect(id);
      },
      onManageProfiles: (): void => {
        if (!this.forms.sheet.visible('switch')) return;
        this.forms.sheet = this.forms.sheet.close();
        this.onManage();
      }
    })
  }

  private moreAction(action: (id: string) => void): void {
    if (!this.forms.sheet.visible('more')) return;
    const target = this.target();
    this.forms.sheet = this.forms.sheet.close();
    if (target) action(target.id);
  }

  @Builder
  private moreContent() {
    ProfileMoreSheet({
      profile: this.target(),
      busy: this.catalog.busy,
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
