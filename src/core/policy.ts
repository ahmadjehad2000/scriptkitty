import { UsageError, type Finding, type FindingKind } from './model.js';

const TOKENS: Record<string, FindingKind> = {
  changed: 'CHANGED_APPROVED',
  new: 'NEW_SCRIPTED',
  unverifiable: 'UNVERIFIABLE',
  pending: 'PENDING',
  incomplete: 'INCOMPLETE',
};
const ANY: FindingKind[] = ['CHANGED_APPROVED', 'NEW_SCRIPTED', 'UNVERIFIABLE', 'PENDING', 'INCOMPLETE'];
const DEFAULT: FindingKind[] = ['CHANGED_APPROVED', 'NEW_SCRIPTED', 'UNVERIFIABLE'];

export function parseFailOn(s: string | true | undefined): Set<FindingKind> {
  if (s === undefined) return new Set();
  const tokens = s === true ? [] : s.split(',').map((t) => t.trim());
  // R32: a bare flag, an empty value, or only empty tokens (`,`) means the default set.
  if (tokens.every((t) => t === '')) return new Set(DEFAULT);
  const out = new Set<FindingKind>();
  for (const t of tokens) {
    if (t === 'none' || t === '') continue;
    if (t === 'any') ANY.forEach((k) => out.add(k));
    else if (Object.prototype.hasOwnProperty.call(TOKENS, t)) out.add(TOKENS[t]!);
    else {
      const shown = t.length > 40 ? `${t.slice(0, 40)}...` : t;
      throw new UsageError(
        `unknown --fail-on value ${JSON.stringify(shown)}; expected changed, new, unverifiable, pending, incomplete, any or none`,
      );
    }
  }
  return out;
}

export function exitCode(findings: Finding[], failOn: Set<FindingKind>): 0 | 1 | 3 {
  if (failOn.size === 0) return 0;
  if (findings.some((f) => failOn.has(f.kind))) return 1;
  if (findings.some((f) => f.kind === 'INCOMPLETE')) return 3;
  return 0;
}
