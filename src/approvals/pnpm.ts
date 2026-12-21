import { UsageError, type PmApproval } from '../core/model.js';
import { parseStrictYaml, StrictYamlError } from '../util/yamlstrict.js';
import { quoteClip } from '../util/lines.js';
import type { ApprovalReader } from './types.js';

// spec: https://pnpm.io/settings/build (verified 2026-12-21).
// pnpm-workspace.yaml `allowBuilds` is a map matcher -> true|false. A matcher is a bare name or
// `name@version` / `name@<range> || <range>`; `true` allows builds, `false` never builds, any other
// value (pnpm writes a placeholder string for unreviewed packages) approves nothing.
// Removed in pnpm 11 but still read by pnpm 10 and older: `onlyBuiltDependencies` (-> true),
// `neverBuiltDependencies` and `ignoredBuiltDependencies` (-> false), in pnpm-workspace.yaml and in
// package.json#pnpm. Like the npm reader, matchers are reduced to a name (everything from the last '@'
// that is not at position 0 is dropped): scriptkitty's own digest pin is the real control, and a `false`
// for a name in any source suppresses approval of that name.

const WS = 'pnpm-workspace.yaml';
const PJ = 'package.json#pnpm';

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function nameOf(matcher: string, where: string): string {
  const at = matcher.lastIndexOf('@');
  const name = at > 0 ? matcher.slice(0, at) : matcher;
  if (name === '') throw new UsageError(`${where}: bad matcher ${quoteClip(matcher)}`);
  return name;
}

function list(v: unknown, field: string, where: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new UsageError(`${where}: ${quoteClip(field)} is not a list`);
  return v.map((x) => {
    if (typeof x !== 'string') throw new UsageError(`${where}: ${quoteClip(field)} has a non-string entry`);
    return nameOf(x, where);
  });
}

function loadWorkspace(text: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = parseStrictYaml(text);
  } catch (e) {
    if (e instanceof StrictYamlError) throw new UsageError(`${WS}: ${e.message}`);
    throw e;
  }
  if (v === null || v === undefined) return {};
  if (!isObj(v)) throw new UsageError(`${WS}: not a mapping`);
  return v;
}

function loadPackageJson(text: string): Record<string, unknown> {
  let doc: unknown;
  try {
    doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new UsageError('package.json: invalid JSON');
  }
  const p = isObj(doc) ? doc['pnpm'] : undefined;
  if (p === undefined) return {};
  if (!isObj(p)) throw new UsageError('package.json: "pnpm" is not an object');
  return p;
}

export function parsePnpmApprovals(workspaceYaml: string | undefined, packageJson: string | undefined): PmApproval[] {
  const ws = workspaceYaml === undefined ? {} : loadWorkspace(workspaceYaml);
  const pj = packageJson === undefined ? {} : loadPackageJson(packageJson);
  const yes = new Map<string, string>();
  const no = new Set<string>();
  const allow = (name: string, via: string): void => {
    if (!yes.has(name)) yes.set(name, via);
  };

  const ab = ws['allowBuilds'];
  if (ab !== undefined && ab !== null) {
    if (!isObj(ab)) throw new UsageError(`${WS}: "allowBuilds" is not a mapping`);
    for (const [matcher, val] of Object.entries(ab)) {
      const name = nameOf(matcher, WS);
      if (val === true) allow(name, `${WS}#allowBuilds`);
      else if (val === false) no.add(name);
    }
  }
  for (const [src, obj, where] of [
    [WS, ws, WS],
    [PJ, pj, 'package.json'],
  ] as const) {
    for (const n of list(obj['onlyBuiltDependencies'], 'onlyBuiltDependencies', where)) {
      allow(n, src === WS ? `${WS}#onlyBuiltDependencies` : `${PJ}.onlyBuiltDependencies`);
    }
    for (const f of ['neverBuiltDependencies', 'ignoredBuiltDependencies']) {
      for (const n of list(obj[f], f, where)) no.add(n);
    }
  }
  return [...yes]
    .filter(([n]) => !no.has(n))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, via]) => ({ name, pm: 'pnpm' as const, via }));
}

export const pnpmApprovals: ApprovalReader = {
  pm: 'pnpm',
  async read(read) {
    return parsePnpmApprovals(await read(WS), await read('package.json'));
  },
};
