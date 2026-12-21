import type { PmId, ResolvedPackage } from '../core/model.js';

export interface LockfileAdapter {
  pm: PmId;
  filenames: readonly string[];
  /** Optional content sniff for adapters sharing a filename (e.g. yarn classic vs berry). */
  accepts?(content: string): boolean;
  parse(content: string, lockfilePath: string): ResolvedPackage[];
}

export class LockfileError extends Error {
  override name = 'LockfileError';
}
