import { formatProfileRef, ProfileMeta, UiProfileState } from '@proxypane/profile-store';

export class ProfileSnapshot {
  readonly profiles: ProfileMeta[] = [];
  readonly selectedProfileId: string = '';
  readonly selectedRef: string = '';
  readonly selected: ProfileMeta | undefined = undefined;
  readonly hasSelectedProfile: boolean = false;
  readonly busy: boolean = false;
  readonly writeBlocked: boolean = false;
  readonly refreshingProfileId: string = '';
  readonly catalogReadFailed: boolean = false;
  readonly error: string = '';

  constructor(state?: UiProfileState) {
    if (!state) return;
    this.profiles = state.profiles;
    this.selectedProfileId = state.selectedProfileId;
    this.selected = state.selectedMeta;
    if (this.selected?.current) this.selectedRef = formatProfileRef(this.selected.id, this.selected.current.rev);
    this.hasSelectedProfile = state.hasSelectedProfile;
    this.busy = state.profileBusy;
    this.writeBlocked = state.writeBlocked;
    this.refreshingProfileId = state.refreshingProfileId;
    this.catalogReadFailed = state.catalogReadFailed;
    this.error = state.profileErrorText;
  }

  // A rejected import can leave an error banner on a readable, unselected catalog.
  get profileUnavailable(): boolean {
    return this.catalogReadFailed || (!this.hasSelectedProfile && this.selectedProfileId.length > 0);
  }

  find(id: string): ProfileMeta | undefined {
    return id ? this.profiles.find((item: ProfileMeta): boolean => item.id === id) : undefined;
  }
}
