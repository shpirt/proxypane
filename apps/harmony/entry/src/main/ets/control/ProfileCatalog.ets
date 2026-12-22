import { ProfileMeta, UiProfileState } from '@proxypane/profile-store';

export class ProfileSnapshot {
  readonly profiles: ProfileMeta[] = [];
  readonly selectedProfileId: string = '';
  readonly selected: ProfileMeta | undefined = undefined;
  readonly hasSelectedProfile: boolean = false;
  readonly busy: boolean = false;
  readonly selectionBusy: boolean = false;
  readonly refreshingProfileId: string = '';
  readonly error: string = '';

  constructor(state?: UiProfileState) {
    if (!state) return;
    this.profiles = state.profiles;
    this.selectedProfileId = state.selectedProfileId;
    this.selected = state.selectedMeta;
    this.hasSelectedProfile = state.hasSelectedProfile;
    this.busy = state.profileBusy;
    this.selectionBusy = state.selectionBusy;
    this.refreshingProfileId = state.refreshingProfileId;
    this.error = state.profileErrorText;
  }

  find(id: string): ProfileMeta | undefined {
    return id ? this.profiles.find((item: ProfileMeta): boolean => item.id === id) : undefined;
  }
}
