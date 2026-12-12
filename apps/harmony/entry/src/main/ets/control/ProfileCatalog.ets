import { ProfileMeta, UiProfileState } from '@proxypane/profile-store';

// Only UiProfileController publishes the selection. A session may still run a different revision.
@Observed
export class ProfileCatalog {
  profiles: ProfileMeta[] = [];
  selectedProfileId: string = '';
  selected: ProfileMeta | undefined = undefined;
  hasSelectedProfile: boolean = false;
  busy: boolean = false;
  refreshingProfileId: string = '';
  error: string = '';

  update(state: UiProfileState): void {
    this.profiles = state.profiles;
    this.selectedProfileId = state.selectedProfileId;
    this.selected = state.selectedMeta;
    this.hasSelectedProfile = state.hasSelectedProfile;
    this.busy = state.profileBusy;
    this.refreshingProfileId = state.refreshingProfileId;
    this.error = state.profileErrorText;
  }

  find(id: string): ProfileMeta | undefined {
    return id ? this.profiles.find((item: ProfileMeta): boolean => item.id === id) : undefined;
  }
}
