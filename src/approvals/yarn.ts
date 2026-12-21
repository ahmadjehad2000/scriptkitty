import { UsageError, type PmApproval } from '../core/model.js';
import { isObj, parseStrictYaml, StrictYamlError } from '../util/yamlstrict.js';
import type { ApprovalReader } from './types.js';

/** Yarn 1 has no install-script approval mechanism: it runs every install script. */
export const yarnClassicApprovals: ApprovalReader = {
  pm: 'yarn-classic',
  async read() {
    return [];
  },
};

// spec: https://yarnpkg.com/configuration/yarnrc#enableScripts and
// https://yarnpkg.com/configuration/manifest#dependenciesMeta (read 2026-12-21), checked against the source of
// Yarn 4.19.0 (@yarnpkg/cli-dist), which decides with extractBuildRequest + Project.getDependencyMeta:
// - a package's build is skipped when its root-manifest meta has `built === false`, or when `enableScripts` is
//   false and `built` is not true. So `dependenciesMeta.<name>.built: true` is an explicit allow ONLY when
//   enableScripts is false; with enableScripts true every third-party build runs and `built: true` changes nothing.
// - enableScripts defaults to false since Yarn 4.14.0 but to true before it, and `yarn install` writes
//   `enableScripts: true` into .yarnrc.yml when the lockfile predates Yarn 4.14 (lockfile version < 9). Its value
//   can also come from the environment (YARN_ENABLE_SCRIPTS) or a home/parent .yarnrc.yml, which a repository
//   does not show. So only an explicit `enableScripts: false` (or "0") in the project's .yarnrc.yml counts as
//   false; unset, true, or anything env-interpolated reads as "Yarn may run every install script": no approvals.
// - .yarnrc.yml is read only in the YAML subset Yarn writes (a file outside it approves nothing, see
//   scriptsDisabled); package.json must be valid JSON.
// - only the top-level manifest's dependenciesMeta is read (workspaces' are ignored). Keys are `name` or
//   `name@<exact version>`; 4.19.0 throws on a range key (`name@^1`), and newer docs mention globs and ranges,
//   so any key that is not `name` or `name@<semver>` approves nothing. `built` must be the boolean true (a string
//   is a manifest error Yarn ignores). Approvals are name-level, like the npm and pnpm readers: a `built: false`
//   under any key for a name suppresses it, and scriptkitty's own digest pins remain the real control.

const NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const EXACT = /^v?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * True only for an explicit, literal `enableScripts: false` (Yarn's boolean parser also reads "0") in a
 * .yarnrc.yml written in the YAML subset Yarn itself writes, where js-yaml (Yarn) and `yaml` agree. Any other
 * file reads as "not disabled": no approvals, so a YAML quirk can only ever add findings.
 */
function scriptsDisabled(rcText: string | undefined): boolean {
  if (rcText === undefined) return false;
  let rc: unknown;
  try {
    rc = parseStrictYaml(rcText, { failsafe: true, yarnSubset: true, sequences: true });
  } catch (e) {
    if (e instanceof StrictYamlError) return false;
    throw e;
  }
  if (!isObj(rc)) return false;
  const v = rc['enableScripts'];
  return v === 'false' || v === '0';
}

/** `name` of a dependenciesMeta key `name` or `name@<exact version>`, else undefined (approves nothing). */
function metaName(key: string): string | undefined {
  const at = key.indexOf('@', 1);
  const name = at < 0 ? key : key.slice(0, at);
  if (name.length > 214 || !NAME.test(name)) return undefined;
  if (at >= 0 && !EXACT.test(key.slice(at + 1))) return undefined;
  return name;
}

export function parseYarnBerryApprovals(rcText: string | undefined, packageJson: string | undefined): PmApproval[] {
  if (!scriptsDisabled(rcText) || packageJson === undefined) return [];
  let doc: unknown;
  try {
    doc = JSON.parse(packageJson.charCodeAt(0) === 0xfeff ? packageJson.slice(1) : packageJson);
  } catch {
    throw new UsageError('package.json: invalid JSON');
  }
  // Manifest.load skips (with a recorded error) a dependenciesMeta or an entry that is not an object
  const meta = isObj(doc) ? doc['dependenciesMeta'] : undefined;
  if (!isObj(meta)) return [];
  const yes = new Set<string>();
  const no = new Set<string>();
  for (const [key, val] of Object.entries(meta)) {
    const name = metaName(key);
    if (name === undefined || !isObj(val)) continue;
    if (val['built'] === true) yes.add(name);
    else if (val['built'] === false) no.add(name);
  }
  return [...yes]
    .filter((n) => !no.has(n))
    .sort()
    .map((name) => ({ name, pm: 'yarn-berry' as const, via: 'package.json#dependenciesMeta.built' }));
}

export const yarnBerryApprovals: ApprovalReader = {
  pm: 'yarn-berry',
  async read(read) {
    return parseYarnBerryApprovals(await read('.yarnrc.yml'), await read('package.json'));
  },
};
