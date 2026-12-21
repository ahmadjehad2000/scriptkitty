import type { PmApproval, PmId } from '../core/model.js';
import type { ReadFile } from '../util/fsread.js';

export interface ApprovalReader {
  pm: PmId;
  read(read: ReadFile): Promise<PmApproval[]>;
}
