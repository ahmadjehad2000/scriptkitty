import type { PmId, ResolvedPackage } from '../core/model.js';
import type { ReadFile } from '../util/fsread.js';

export interface LockfileAdapter {
  pm: PmId;
  filenames: readonly string[];
  /** Optional content sniff for adapters sharing a filename (e.g. yarn classic vs berry). */
  accepts?(content: string): boolean;
  parse(content: string, lockfilePath: string): ResolvedPackage[];
  /**
   * Optional: adjust the parsed entries with what the package manager also reads from the same tree when it
   * installs from this lockfile (Bun applies package.json#patchedDependencies, which bun.lock need not record).
   * `read` is that tree (head or base); the engine calls this right after `parse`.
   */
  refine?(pkgs: ResolvedPackage[], read: ReadFile, lockfilePath: string): Promise<ResolvedPackage[]>;
}

export class LockfileError extends Error {
  override name = 'LockfileError';
}

/** No lockfile at all (as opposed to an unreadable or unsupported one). */
export class NoLockfileError extends LockfileError {
  override name = 'NoLockfileError';
}
