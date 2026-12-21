import type { PmApproval, PmId } from '../core/model.js';
import type { ReadFile } from '../util/fsread.js';
import { bunApprovals } from './bun.js';
import { denoApprovals } from './deno.js';
import { npmApprovals } from './npm.js';
import { pnpmApprovals } from './pnpm.js';
import { yarnBerryApprovals, yarnClassicApprovals } from './yarn.js';
import type { ApprovalReader } from './types.js';

const readers: ApprovalReader[] = [npmApprovals, pnpmApprovals, yarnClassicApprovals, yarnBerryApprovals, bunApprovals, denoApprovals];

/** Later tasks append readers here. Idempotent. */
export function registerApprovalReader(r: ApprovalReader): void {
  if (!readers.includes(r)) readers.push(r);
}

export async function readApprovals(pms: PmId[], read: ReadFile, lockfiles?: readonly string[]): Promise<PmApproval[]> {
  const out: PmApproval[] = [];
  for (const r of readers) if (pms.includes(r.pm)) out.push(...(await r.read(read, lockfiles)));
  return out;
}
