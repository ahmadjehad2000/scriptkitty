import { UsageError, type PmApproval } from '../core/model.js';
import { quoteClip } from '../util/lines.js';
import type { ApprovalReader } from './types.js';

// spec: https://docs.npmjs.com/cli/v12/commands/npm-approve-scripts/ (verified 2026-12-21).
// package.json#allowScripts is an object: key `pkg` (any version) or `pkg@version` /
// `pkg@<range> || <range>`; value `true` approves, `false` denies and "always wins".
// The docs give no full grammar, so we strip everything from the LAST '@' that is not at
// position 0 and treat the approval as name-level. That is acceptable only because
// scriptkitty's own digest pin is the real control; this reader never grants more than a pin allows.
// A `false` for a name (any key shape) suppresses approval of that name.
export function parseAllowScripts(pkgJson: string): PmApproval[] {
  let doc: unknown;
  try {
    doc = JSON.parse(pkgJson.charCodeAt(0) === 0xfeff ? pkgJson.slice(1) : pkgJson);
  } catch {
    throw new UsageError('package.json: invalid JSON');
  }
  const allow = (doc as { allowScripts?: unknown } | null)?.allowScripts;
  if (typeof allow !== 'object' || allow === null || Array.isArray(allow)) return [];
  const yes = new Set<string>();
  const no = new Set<string>();
  for (const [key, val] of Object.entries(allow as Record<string, unknown>)) {
    const at = key.lastIndexOf('@');
    const name = at > 0 ? key.slice(0, at) : key;
    if (name === '') throw new UsageError(`package.json: bad allowScripts key ${quoteClip(key)}`);
    if (val === true) yes.add(name);
    else if (val === false) no.add(name);
  }
  return [...yes]
    .filter((n) => !no.has(n))
    .sort()
    .map((name) => ({ name, pm: 'npm' as const, via: 'package.json#allowScripts' }));
}

export const npmApprovals: ApprovalReader = {
  pm: 'npm',
  async read(read) {
    const text = await read('package.json');
    return text === undefined ? [] : parseAllowScripts(text);
  },
};
