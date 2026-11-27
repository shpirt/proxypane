import { DerivationError, deriveSingBox, SING_BOX_DIALECT, SING_BOX_FAMILY } from './SingBoxProfile';

/** The package's compiled-in core as the UI may see it: identity and the offline profile check.
 * This is the only core-specific surface the UI imports; sessions go through the control channel.
 */
export interface ProfileCheck {
  ok: boolean;
  /** Diagnostic code when refused ('' when accepted); never profile content. */
  code: string;
  /** Profile fields the platform will override, as codes. */
  notes: string[];
}

/** The registered coreId (config/cores.json); names the core's per-profile working directory. */
export const CORE_ID = 'sing-box';
export const CORE_FAMILY = SING_BOX_FAMILY;
export const CORE_DIALECT = SING_BOX_DIALECT;

function sanitizeCheckCode(code: string): string {
  const cleaned = code.replace(/[^a-z0-9_:.\[\]$+-]/gi, '_').slice(0, 96);
  return cleaned.length > 0 ? cleaned : 'invalid';
}

/** The same derivation the Extension runs at start; no network, no side effects. */
export function checkProfile(body: string): ProfileCheck {
  try {
    const derived = deriveSingBox(body);
    return { ok: true, code: '', notes: derived.notes };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof DerivationError ? sanitizeCheckCode(error.code) : 'invalid',
      notes: []
    };
  }
}
