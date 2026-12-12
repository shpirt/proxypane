import { ProfileCatalog } from '../control/ProfileCatalog';
import { ProfileMeta, UiProfileController } from '@proxypane/profile-store';
import { ProfileSheet, ProfileSheetKind } from '../control/ProfileSheet';
import { ThemeColors } from '../theme/ThemeTokens';
import { AddProfileSheet } from './AddProfileSheet';
import { EditProfileSheet } from './EditProfileSheet';
import { ProfileInfoSheet } from './ProfileInfoSheet';
import { ProfileMoreSheet } from './ProfileMoreSheet';
import { SwitchProfileSheet } from './SwitchProfileSheet';

// All entry points share one sheet transition. Each draft stays inside ProfileSheets.
@Observed
export class ProfileForms {
  sheet: ProfileSheet = new ProfileSheet();
  addError: string = '';
  editError: string = '';

  open(kind: ProfileSheetKind, id: string = ''): void {
    this.sheet = this.sheet.open(kind, id);
  }

  updateErrors(add: string, edit: string): void {
    if (this.addError !== add) this.addError = add;
    if (this.editError !== edit) this.editError = edit;
  }
}

@Component
export struct ProfileSheets {
  @ObjectLink forms: ProfileForms;
  @Prop preferType: SheetType = SheetType.BOTTOM;
  @ObjectLink catalog: ProfileCatalog;
  @Prop runningProfileId: string = '';
  @Prop sessionActive: boolean = false;
  controller: UiProfileController | undefined = undefined;
  onManage: () => void = (): void => {};

  @State private addName: string = '';
  @State private editName: string | undefined = undefined;
  @State private url: string = '';
  @State private generation: number = 0;
  private disposed: boolean = false;

  aboutToDisappear(): void {
    this.disposed = true;
  }

  private target(): ProfileMeta | undefined {
    return this.catalog.find(this.forms.sheet.profileId);
  }

  private dismissed(kind: ProfileSheetKind): void {
    if (this.disposed || this.forms.sheet.kind !== kind) return;
    if (kind === 'add' || kind === 'edit') {
      this.generation += 1;
      this.url = '';
      if (kind === 'add') {
        this.controller?.updateAddDraft();
      } else {
        this.editName = undefined;
        this.controller?.updateEditDraft();
      }
    }
    this.forms.sheet = this.forms.sheet.dismissed(kind, this.target() !== undefined);
  }

  private options(kind: ProfileSheetKind, title: string): SheetOptions {
    return {
      title: { title: title },
      height: SheetSize.FIT_CONTENT,
      preferType: this.preferType,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: true,
      backgroundColor: kind === 'switch' ? ThemeColors.bgCard : ThemeColors.bgCanvas,
      onDisappear: (): void => { this.dismissed(kind); }
    };
  }

  private submitAdd(): void {
    if (!this.forms.sheet.visible('add') || this.catalog.busy) return;
    this.generation += 1;
    this.controller?.submitAddSubscription(this.addName, this.url, (): void => {
      if (this.disposed || !this.forms.sheet.visible('add')) return;
      this.addName = '';
      this.forms.sheet = this.forms.sheet.close();
    }, (): void => { this.url = ''; });
  }

  private submitEdit(): void {
    const target = this.target();
    if (!this.forms.sheet.visible('edit') || !target || this.catalog.busy) return;
    this.generation += 1;
    this.controller?.runSaveEdit(target.id, this.editName ?? target.name, this.url, (): void => {
      if (this.disposed || !this.forms.sheet.visible('edit') || this.forms.sheet.profileId !== target.id) return;
      this.forms.sheet = this.forms.sheet.close();
    }, (): void => { this.url = ''; });
  }

  @Builder
  private addContent() {
    AddProfileSheet({
      subName: this.addName,
      subUrl: this.url,
      profileBusy: this.catalog.busy,
      errorText: this.forms.addError,
      sheetGen: this.generation,
      onNameChange: (value: string): void => {
        if (!this.forms.sheet.visible('add') || value === this.addName) return;
        this.addName = value;
        this.controller?.updateAddDraft(this.forms.addError);
      },
      onUrlChange: (value: string): void => {
        if (!this.forms.sheet.visible('add') || value === this.url) return;
        this.url = value;
        this.controller?.updateAddDraft();
      },
      onSubmitSubscription: (): void => { this.submitAdd(); },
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
      draftUrl: this.url,
      busy: this.catalog.busy,
      errorText: this.forms.editError,
      sheetGen: this.generation,
      onNameChange: (value: string): void => {
        if (!this.forms.sheet.visible('edit') || value === (this.editName ?? this.target()?.name)) return;
        this.editName = value;
        this.controller?.updateEditDraft();
      },
      onUrlChange: (value: string): void => {
        if (!this.forms.sheet.visible('edit') || value === this.url) return;
        this.url = value;
        this.controller?.updateEditDraft();
      },
      onSave: (): void => { this.submitEdit(); },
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
      onEdit: (): void => { this.forms.sheet = this.forms.sheet.close('edit'); },
      onShowInfo: (): void => { this.forms.sheet = this.forms.sheet.close('info'); },
      onReimportLocal: (): void => { this.moreAction((id: string): void => this.controller?.replaceLocal(id)); },
      onRollback: (): void => { this.moreAction((id: string): void => this.controller?.rollback(id)); },
      onAskDelete: (): void => { this.moreAction((id: string): void => this.controller?.askDelete(id)); }
    })
  }

  @Builder
  private infoContent() {
    ProfileInfoSheet({ profile: this.target() })
  }

  build() {
    Column() {
      Column()
        .bindSheet(this.forms.sheet.visible('add'), this.addContent(), this.options('add', '添加订阅'))
      Column()
        .bindSheet(this.forms.sheet.visible('switch'), this.switchContent(), this.options('switch', '切换配置'))
      Column()
        .bindSheet(this.forms.sheet.visible('more'), this.moreContent(),
          this.options('more', this.target()?.name ?? '更多操作'))
      Column()
        .bindSheet(this.forms.sheet.visible('edit'), this.editContent(),
          this.options('edit', this.target()?.source === 'subscription' ? '编辑名称与链接' : '重命名'))
      Column()
        .bindSheet(this.forms.sheet.visible('info'), this.infoContent(), this.options('info', '配置信息'))
    }
    .height(0)
  }
}
