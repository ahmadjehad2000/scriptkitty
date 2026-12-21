import type { PmApproval } from '../core/model.js';
import { LockfileError } from '../lockfiles/types.js';
import { parseJsonc } from '../util/jsonc.js';
import type { ApprovalReader } from './types.js';

// spec: https://bun.com/docs/install/lifecycle (read 2026-12-21), checked with Bun 1.4.4 against packages whose
// postinstall writes a marker file (task-17 report, "trustedDependencies"):
// - Bun runs a dependency's lifecycle scripts only when its real package name (not an npm alias, not
//   `name@version`, case-sensitive) is in package.json#trustedDependencies, or, when that field is absent, in
//   Bun's built-in default trusted list. An explicit trustedDependencies (even `[]`) REPLACES the default list.
// - bun.lock also carries a trustedDependencies copy; Bun ignores it when installing (only the lockfile listing
//   a name ran nothing; only package.json listing it ran the script). So only package.json is read here.
// - Bun's built-in default trusted list is NOT treated as an approval (plan decision): it is a property of the
//   Bun release, not a decision anyone made for this repository, and it changes between releases. Packages on it
//   that run install code show up as unapproved findings until pinned.
// - Bun refuses to install with a trustedDependencies that is not an array of strings ("trustedDependencies
//   expects an array of strings"); refused here too. Bun reads package.json as JSONC and keeps the FIRST of
//   duplicate keys (JSON.parse keeps the last): duplicate keys are refused (util/jsonc.ts).

export function parseBunApprovals(packageJson: string): PmApproval[] {
  let doc: unknown;
  try {
    doc = parseJsonc(packageJson);
  } catch (e) {
    if (e instanceof LockfileError) throw new LockfileError(`package.json: ${e.message}`);
    throw e;
  }
  const td = typeof doc === 'object' && doc !== null && !Array.isArray(doc) ? (doc as Record<string, unknown>)['trustedDependencies'] : undefined;
  if (td === undefined) return [];
  if (!Array.isArray(td) || td.some((n) => typeof n !== 'string')) {
    throw new LockfileError('package.json: "trustedDependencies" must be an array of strings (Bun refuses anything else)');
  }
  return [...new Set(td as string[])].sort().map((name) => ({ name, pm: 'bun' as const, via: 'package.json#trustedDependencies' }));
}

export const bunApprovals: ApprovalReader = {
  pm: 'bun',
  async read(read) {
    const text = await read('package.json');
    return text === undefined ? [] : parseBunApprovals(text);
  },
};
