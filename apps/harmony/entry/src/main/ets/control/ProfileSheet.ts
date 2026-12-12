export type ProfileSheetKind = 'add' | 'switch' | 'more' | 'edit' | 'info';
type NextSheet = 'edit' | 'info';

// Keep the outgoing content and its target until ArkUI finishes dismissing the sheet.
export class ProfileSheet {
  readonly kind: ProfileSheetKind | 'none';
  readonly profileId: string;
  private readonly next: NextSheet | 'none' | undefined;

  constructor(kind: ProfileSheetKind | 'none' = 'none', profileId: string = '', next?: NextSheet | 'none') {
    this.kind = kind;
    this.profileId = profileId;
    this.next = next;
  }

  open(kind: ProfileSheetKind, id: string = ''): ProfileSheet {
    if (this.kind !== 'none') return this;
    const needsProfile = kind !== 'add' && kind !== 'switch';
    if (needsProfile !== (id.length > 0)) return this;
    return new ProfileSheet(kind, id);
  }

  visible(kind: ProfileSheetKind): boolean {
    return this.kind === kind && this.next === undefined;
  }

  close(next: NextSheet | 'none' = 'none'): ProfileSheet {
    if (this.kind === 'none' || this.next !== undefined) return this;
    if (next !== 'none' && this.kind !== 'more') return this;
    return new ProfileSheet(this.kind, this.profileId, next);
  }

  dismissed(kind: ProfileSheetKind, targetExists: boolean): ProfileSheet {
    if (kind !== this.kind) return this;
    if (this.next !== undefined && this.next !== 'none' && targetExists) {
      return new ProfileSheet(this.next, this.profileId);
    }
    return new ProfileSheet();
  }
}
