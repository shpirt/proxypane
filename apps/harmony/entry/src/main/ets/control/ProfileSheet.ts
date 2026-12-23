export type ProfileSheetKind = 'add' | 'switch' | 'more' | 'edit' | 'info';

// Keep the content and target during dismissal, but never present a closing sheet again.
export class ProfileSheet {
  readonly kind: ProfileSheetKind | 'none';
  readonly profileId: string;
  private readonly closing: boolean;

  constructor(kind: ProfileSheetKind | 'none' = 'none', profileId: string = '', closing: boolean = false) {
    this.kind = kind;
    this.profileId = profileId;
    this.closing = closing;
  }

  open(kind: ProfileSheetKind, id: string = ''): ProfileSheet {
    if (this.kind !== 'none') return this;
    const needsProfile = kind !== 'add' && kind !== 'switch';
    if (needsProfile !== (id.length > 0)) return this;
    return new ProfileSheet(kind, id);
  }

  canReopen(writeBlocked: boolean, targetExists: boolean): boolean {
    if (writeBlocked && (this.kind === 'add' || this.kind === 'edit')) return false;
    return this.presented() && (!this.profileId || targetExists);
  }

  presented(): boolean {
    return this.kind !== 'none' && !this.closing;
  }

  visible(kind: ProfileSheetKind): boolean {
    return this.kind === kind && !this.closing;
  }

  followUp(kind: 'edit' | 'info', targetExists: boolean): ProfileSheet {
    if (!this.visible('more')) return this;
    return targetExists ? new ProfileSheet(kind, this.profileId) : this.close();
  }

  close(): ProfileSheet {
    return this.presented() ? new ProfileSheet(this.kind, this.profileId, true) : this;
  }

  dismissed(): ProfileSheet {
    return this.closing ? new ProfileSheet() : this;
  }
}
