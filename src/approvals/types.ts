import type { PmApproval, PmId } from '../core/model.js';
import type { ReadFile } from '../util/fsread.js';

export interface ApprovalReader {
  pm: PmId;
  /** `lockfiles`: the paths of the detected lockfiles, for a reader whose config sits beside its lockfile. */
  read(read: ReadFile, lockfiles?: readonly string[]): Promise<PmApproval[]>;
}
