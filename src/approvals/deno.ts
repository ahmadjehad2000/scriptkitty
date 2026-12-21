import * as path from 'node:path';
import type { PmApproval } from '../core/model.js';
import { readDenoConfig } from '../lockfiles/deno.js';
import { LockfileError } from '../lockfiles/types.js';
import { parseJsonc } from '../util/jsonc.js';
import type { ApprovalReader } from './types.js';

// spec: https://docs.deno.com/runtime/reference/cli/install/ and the deno.json schema of Deno 2.9.9
// (cli/schemas/config-file.v1.json, read 2026-12-21); Deno 2.9.9 source (libs/config/deno_json: AllowScriptsConfig,
// libs/npm_installer: factory.rs lifecycle_scripts_config, lifecycle_scripts.rs can_run_scripts); observed with real
// `deno install --frozen` against packages whose scripts write a marker file (task-18 report):
// - Deno runs an npm package's lifecycle scripts (with a node_modules folder) only when it is allowed: by the CLI
//   flag `--allow-scripts[=npm:<pkg>,…]`, or, when that flag is not given, by the ROOT deno.json `allowScripts`
//   (`deno approve-scripts` writes it). A member's allowScripts is ignored with a "root only" warning.
// - allowScripts: `true` (every package), `false`/null/absent (none), a list of `npm:<name>[@<version req>]`, or an
//   object `{ "allow": true | [list], "deny": [list] }` (unknown keys refused). Entries match the real package
//   name and the req against the version; `jsr:` entries are dropped; a tag is refused; deny always wins.
//   Any other shape makes Deno refuse the config.
// - Here: each listed `npm:` name is an approval of that name (any version, as for npm: scriptkitty's own digest
//   pin is the real control), minus every name the deny list names. A blanket allow (`true`, `allow: true`)
//   approves nothing (toward more findings; the text report notes it, and that `--allow-scripts` on the command
//   line replaces deno.json's list).
// - The config is the root deno.json, else deno.jsonc (Deno's discovery order), read as strict JSONC.

const NPM_REQ = /^npm:((?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*)(?:@.*)?$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The approvals of one deno.json text (`file` names it in messages and in `via`). */
export function parseDenoApprovals(text: string, file: string): PmApproval[] {
  let doc: unknown;
  try {
    doc = parseJsonc(text);
  } catch (e) {
    if (e instanceof LockfileError) throw new LockfileError(`${file}: ${e.message}`);
    throw e;
  }
  return approvalsOf(isObj(doc) ? doc : {}, file);
}

function approvalsOf(doc: Record<string, unknown>, file: string): PmApproval[] {
  const fail = (): LockfileError => new LockfileError(`${file}: "allowScripts" is not one Deno reads (true, false, a list of "npm:<name>" strings, or { "allow", "deny" })`);
  const names = (v: unknown): string[] => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw fail();
    return (v as string[]).map((x) => NPM_REQ.exec(x)?.[1]).filter((x): x is string => x !== undefined);
  };
  const cfg = doc['allowScripts'];
  let allow: string[] = [];
  let deny: string[] = [];
  if (cfg === undefined || cfg === null || typeof cfg === 'boolean') allow = [];
  else if (Array.isArray(cfg)) allow = names(cfg);
  else if (isObj(cfg)) {
    for (const k of Object.keys(cfg)) if (k !== 'allow' && k !== 'deny') throw fail();
    const a = cfg['allow'];
    if (a !== undefined && typeof a !== 'boolean') allow = names(a);
    if (cfg['deny'] !== undefined) deny = names(cfg['deny']);
  } else throw fail();
  const no = new Set(deny);
  return [...new Set(allow)]
    .filter((n) => !no.has(n))
    .sort()
    .map((name) => ({ name, pm: 'deno' as const, via: `${file}#allowScripts` }));
}

export const denoApprovals: ApprovalReader = {
  pm: 'deno',
  // Deno reads allowScripts from the deno.json beside the deno.lock it uses (the root one when none is given).
  // Limit (findings r2 m1): a PmApproval has no lockfile scope (name + pm + via) and the engine matches approvals
  // by name, so with several deno.lock files a name allowed beside one counts as approved for all of them. The
  // model is left as it is; `via` names the deno.json each approval came from.
  async read(read, lockfiles) {
    const locks = (lockfiles ?? []).filter((p) => path.posix.basename(p) === 'deno.lock');
    const dirs = [...new Set(locks.length === 0 ? [''] : locks.map((p) => path.posix.dirname(p)))];
    const out: PmApproval[] = [];
    for (const dir of dirs) {
      const cfg = await readDenoConfig(read, dir);
      if (cfg !== undefined) out.push(...approvalsOf(cfg.doc, cfg.file));
    }
    return out;
  },
};
