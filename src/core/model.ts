export type PmId = 'npm' | 'pnpm' | 'yarn-classic' | 'yarn-berry' | 'bun' | 'deno';
export type Source = 'registry' | 'git' | 'tarball' | 'file' | 'link' | 'workspace';

export interface ResolvedPackage {
  name: string;
  version: string;
  source: Source;
  resolved?: string;
  integrity?: string;
  commit?: string;
  hasInstallScript: boolean | 'unknown';
  lockfile: string;
  line?: number;
  /**
   * R51: directories (relative to the lockfile's directory) the package manager installs instead of this
   * entry when `<dir>/package.json` exists in the tree (Yarn 1 turns such a range into `file:<dir>`). Set by
   * adapters; the engine looks each one up and either reclassifies the entry as `file` (keeping only the
   * shadowing directories here) or drops the field.
   */
  localShadow?: string[];
  /**
   * R58: the content the package manager itself verifies, when the lockfile records one that is not an SRI
   * `integrity` (Yarn Berry: `<cacheKey>/<checksum>`). Source pins bind it as well as the ref.
   */
  contentId?: string;
  /**
   * Why an entry was reclassified: R57 (the package manager fetches it from a registry other than the one
   * scriptkitty checks, or one it cannot tell) or a Bun patch applied at install. Shown in the finding.
   */
  registryNote?: string;
  /**
   * Why no pin can cover this entry (R67, Bun C4): what the package manager installs is bound by nothing a pin
   * can name. Such an entry is a non-registry entry that stays UNVERIFIABLE; `addPin` refuses it.
   */
  unpinnable?: string;
  /**
   * Yarn Berry: the locator (`resolution`) Yarn fetches for this entry. R67d: Yarn names its cache zips and
   * unplugged directories after it (structUtils.slugifyLocator), so the engine can tell which entry a committed
   * file belongs to.
   */
  berryLocator?: string;
}

export type ScriptName = 'preinstall' | 'install' | 'postinstall';
export const SCRIPT_NAMES: readonly ScriptName[] = ['preinstall', 'install', 'postinstall'];

export interface ScriptFingerprint {
  hashVersion: 1;
  scripts: Partial<Record<ScriptName, string>>;
  /** Values are sha256 hex of the file bytes, or the literal "missing". */
  launched: Record<string, string>;
  opaque: boolean;
  digest: string;
}

export interface Analyzed {
  pkg: ResolvedPackage;
  scripted: boolean | 'unknown';
  fp?: ScriptFingerprint;
  incomplete?: string;
  /** The (unverified) registry manifest was fetched and its install scripts differ from the tarball's. */
  manifestMismatch?: boolean;
  /** The tarball could not be analysed file by file; `fp` hashes the whole tarball (opaque). */
  fallback?: 'tarball';
  fallbackReason?: string;
}

export type FindingKind =
  | 'CHANGED_APPROVED'
  | 'NEW_SCRIPTED'
  | 'UNVERIFIABLE'
  | 'PENDING'
  | 'PM_APPROVED_UNPINNED'
  | 'STALE_PIN'
  | 'INCOMPLETE';
export type Severity = 'high' | 'warn' | 'info';

export const SEVERITY: Record<FindingKind, Severity> = {
  CHANGED_APPROVED: 'high',
  NEW_SCRIPTED: 'high',
  UNVERIFIABLE: 'high',
  PENDING: 'warn',
  INCOMPLETE: 'warn',
  PM_APPROVED_UNPINNED: 'info',
  STALE_PIN: 'info',
};

export interface Finding {
  kind: FindingKind;
  severity: Severity;
  name: string;
  version?: string;
  fromVersion?: string;
  lockfile?: string;
  line?: number;
  detail: string;
  digest?: string;
  opaque?: boolean;
}

export interface PmApproval {
  name: string;
  pm: PmId;
  /** e.g. `package.json#allowScripts` */
  via: string;
}

/** Usage or configuration error; the CLI maps it to exit code 2. */
export class UsageError extends Error {
  override name = 'UsageError';
}

export interface Report {
  schemaVersion: 1;
  tool: { name: 'scriptkitty'; version: string };
  lockfiles: { path: string; pm: PmId }[];
  summary: {
    deps: number;
    scripted: number;
    changed: number;
    new: number;
    unverifiable: number;
    pending: number;
    incomplete: number;
  };
  findings: Finding[];
  meta?: { pinFileChanged?: boolean };
}
