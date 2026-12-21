import * as path from 'node:path';
import type { ResolvedPackage } from '../core/model.js';
import type { ReadFile } from '../util/fsread.js';
import { parseJsonc } from '../util/jsonc.js';
import { objectKeyLines, quoteClip } from '../util/lines.js';
import { LockfileError, type LockfileAdapter } from './types.js';

// spec (Deno 2.9.9; read in its source at tag v2.9.9 — libs/lockfile, libs/npm/resolution/snapshot.rs,
// libs/npm_installer, libs/npm_cache, libs/config — and observed with `deno install --frozen` against the fake
// registry, evidence in the task-18 report; test/fixtures/deno/adapter/deno.lock is real Deno output, see regen.ts):
// - deno.lock is read with serde_json (no comments or trailing commas; a duplicate key silently keeps the last; a
//   file that does not parse is split as a git merge conflict and BOTH sides are merged). Here it is strict JSON
//   with every duplicate key, comment, trailing comma, byte order mark or conflict marker refused.
// - `version` "5" is read as it is; "4", "3", "2" and a missing version are migrated in memory by asking Deno's
//   registry for each npm package's flags (Deno 2.9.9 installs from a v4 file under --frozen, unchanged); anything
//   else is refused by Deno. Accepted here: "5" and "4" (the formats Deno 2.x writes); "4" entries carry only
//   `integrity` and `dependencies`, so their scripts hint is 'unknown'.
// - Top level: version, specifiers, jsr, npm, redirects, remote, workspace. Deno ignores other keys; refused here.
// - `npm`: key `<name>@<version>` plus an optional peer-variant suffix (`_<peer>@<v>…`, part of the id, not of
//   the version fetched); value fields integrity, tarball, dependencies, optionalDependencies, optionalPeers, os,
//   cpu, deprecated, scripts, bin. Every npm package Deno installs comes from this section: a JSR package's or a
//   remote module's `npm:` import is resolved into it too (observed), so `jsr`, `remote`, `redirects` and
//   `specifiers` cannot bring an npm lifecycle script in by another way; they are checked for shape and ignored.
// - What Deno fetches (snapshot_from_lockfile, tarball cache): `tarball` when present (an http(s) URL on the
//   registry's origin, registry.npmjs.org, or a host with npmrc auth; else Deno refuses the file), otherwise
//   `<registry for the name>/<name>/-/<base>-<version>.tgz` (registry/effective.ts, R75). `integrity` is split at
//   its first '-': sha512 and sha1 are checked against the standard padded base64 of the digest (anything else
//   fails the install: another algorithm, several tokens, `?opts`); without '-' it is a sha1 hex shasum, checked
//   as lower-case hex; absent, nothing is checked (R59: the engine decides by the registry, R57).
// - Lifecycle scripts run only for an entry whose `scripts` is true (has_scripts comes from the lockfile under
//   --frozen; observed: with the flag removed, an allowed package's postinstall does not run), so it is the
//   hasInstallScript hint: true, or false when absent. `deprecated`/`bin` make Deno read the package's extra info
//   from the registry; Deno 2.9.9 keeps no scripts in the packument it caches, so that runs nothing (observed);
//   the tarball's package.json is what runs otherwise, and what the fingerprint reads.
// - `workspace.links` (alias `patches`) names `npm:<name>@<version>` packages linked through deno.json `links`:
//   Deno uses the local folder, downloads nothing and runs none of its scripts (observed) — a 'link' entry. Deno
//   links only folders deno.json names (refine checks it has `links`); a lockfile/config mismatch fails --frozen.
// - refine: the root deno.json (else deno.jsonc), which Deno reads to find the lockfile: a `lock` of false (no
//   lockfile: Deno resolves afresh) or a path other than this deno.lock is refused.

const NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const NUM = '(?:0|[1-9][0-9]{0,14})';
const PRE_ID = `(?:${NUM}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const SEMVER = `${NUM}\\.${NUM}\\.${NUM}(?:-${PRE_ID}(?:\\.${PRE_ID})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?`;
/** `<name>@<version>` and an optional peer-variant suffix (`_<scope+name>@<version>` parts, not checked further). */
const KEY = new RegExp(`^((?:@[^@/]+/)?[^@/]+)@(${SEMVER})((?:_[^_\\s]+)*)$`);
const SRI = /^(?:sha512-[A-Za-z0-9+/]{86}==|sha1-[A-Za-z0-9+/]{27}=)$/;
const SHASUM = /^[0-9a-f]{40}$/;
// A URL whose host and path every reader splits the same way.
const PLAIN_URL = /^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;

const TOP = new Set(['version', 'specifiers', 'jsr', 'npm', 'redirects', 'remote', 'workspace']);
const V5_FIELDS = new Set(['integrity', 'tarball', 'dependencies', 'optionalDependencies', 'optionalPeers', 'os', 'cpu', 'deprecated', 'scripts', 'bin']);
const V4_FIELDS = new Set(['integrity', 'dependencies']);
const LISTS = new Set(['dependencies', 'optionalDependencies', 'optionalPeers', 'os', 'cpu']);
const FLAGS = new Set(['deprecated', 'scripts', 'bin']);
const WORKSPACE_KEYS = new Set(['dependencies', 'packageJson', 'members', 'links', 'patches', 'npmOverrides']);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isStrMap = (v: unknown): boolean => isObj(v) && Object.values(v).every((x) => typeof x === 'string');

/** A sha1 hex shasum as the SRI token of the same digest. */
const shasumSri = (hex: string): string => `sha1-${Buffer.from(hex, 'hex').toString('base64')}`;

/** True when the URL path ends with the registry layout `/<name>/-/<basename>-<version>.tgz`. */
function registryLayout(url: string, name: string, version: string): boolean {
  const pathname = url.slice(url.indexOf('/', url.indexOf('//') + 2));
  return pathname.endsWith(`/${name}/-/${name.slice(name.lastIndexOf('/') + 1)}-${version}.tgz`);
}

/** The `workspace` section: shapes only (Deno recomputes it from the config files and compares). */
function checkWorkspace(ws: unknown, fail: (what: string) => LockfileError): Set<string> {
  const bad = (): LockfileError => fail('has an invalid "workspace"');
  if (ws === undefined) return new Set();
  if (!isObj(ws)) throw bad();
  const member = (m: unknown): void => {
    if (!isObj(m)) throw bad();
    for (const [k, v] of Object.entries(m)) {
      if (k === 'dependencies') {
        if (!isStrList(v)) throw bad();
      } else if (k === 'packageJson') {
        if (!isObj(v)) throw bad();
        for (const [pk, pv] of Object.entries(v)) {
          if (pk === 'dependencies' ? !isStrList(pv) : pk !== 'overrides') throw bad();
        }
      } else throw bad();
    }
  };
  const links = new Set<string>();
  for (const [k, v] of Object.entries(ws)) {
    if (!WORKSPACE_KEYS.has(k)) throw bad();
    if (k === 'dependencies' || k === 'packageJson') member({ [k]: v });
    else if (k === 'members') {
      if (!isObj(v)) throw bad();
      for (const m of Object.values(v)) member(m);
    } else if (k === 'links' || k === 'patches') {
      if (!isObj(v)) throw bad();
      for (const [lk, lv] of Object.entries(v)) {
        if (!isObj(lv)) throw bad();
        links.add(lk);
      }
    }
  }
  return links;
}

function checkSections(doc: Record<string, unknown>, fail: (what: string) => LockfileError): void {
  const bad = (k: string): LockfileError => fail(`has an invalid ${quoteClip(k)}`);
  for (const k of ['specifiers', 'redirects', 'remote']) if (doc[k] !== undefined && !isStrMap(doc[k])) throw bad(k);
  const jsr = doc['jsr'];
  if (jsr !== undefined) {
    if (!isObj(jsr)) throw bad('jsr');
    for (const v of Object.values(jsr)) {
      if (!isObj(v) || typeof v['integrity'] !== 'string') throw bad('jsr');
      for (const [f, x] of Object.entries(v)) if (f !== 'integrity' && !(f === 'dependencies' && isStrList(x))) throw bad('jsr');
    }
  }
}

export const denoAdapter: LockfileAdapter = {
  pm: 'deno',
  filenames: ['deno.lock'],
  parse(content, lockfilePath) {
    let doc: unknown;
    try {
      doc = parseJsonc(content, { json: true });
    } catch (e) {
      if (e instanceof LockfileError) throw new LockfileError(`${lockfilePath}: ${e.message}`);
      throw e;
    }
    const fail = (what: string): LockfileError => new LockfileError(`${lockfilePath}: ${what}`);
    if (!isObj(doc)) throw fail('not a lockfile object');
    const version = doc['version'];
    if (version !== '5' && version !== '4') {
      throw fail(`unsupported deno.lock version ${typeof version === 'string' ? quoteClip(version) : String(version)} (Deno 2.x writes "5", earlier releases "4")`);
    }
    for (const k of Object.keys(doc)) if (!TOP.has(k)) throw fail(`unknown top-level key ${quoteClip(k)}`);
    checkSections(doc, fail);
    const links = checkWorkspace(doc['workspace'], fail);
    const npm = doc['npm'] ?? {};
    if (!isObj(npm)) throw fail('has an invalid "npm"');
    const fields = version === '5' ? V5_FIELDS : V4_FIELDS;

    // line numbers from the "npm" section on (a `jsr` key can spell the same name@version)
    let lines = new Map<string, number>();
    try {
      const at = /^[ \t]*"npm"[ \t]*:/m.exec(content)?.index ?? 0;
      const before = content.slice(0, at).split('\n').length - 1;
      for (const [k, l] of objectKeyLines(content.slice(at))) lines.set(k, l + before);
    } catch {
      // cosmetic
    }
    const out: ResolvedPackage[] = [];
    for (const [key, raw] of Object.entries(npm)) {
      const bad = (what: string): LockfileError => fail(`npm entry ${quoteClip(key)} ${what}`);
      const m = KEY.exec(key);
      if (m === null || !NAME.test(m[1]!) || m[1]!.length > 214) throw fail(`has an invalid npm package key ${quoteClip(key)}`);
      const name = m[1]!;
      const ver = m[2]!;
      if (!isObj(raw)) throw bad('is not an object');
      for (const [f, v] of Object.entries(raw)) {
        if (!fields.has(f)) throw bad(`has an unknown field ${quoteClip(f)}`);
        const ok = LISTS.has(f) ? isStrList(v) : FLAGS.has(f) ? typeof v === 'boolean' : typeof v === 'string';
        if (!ok) throw bad(`has an invalid field ${quoteClip(f)}`);
      }
      const pkg: ResolvedPackage = {
        name,
        version: ver,
        source: 'registry',
        hasInstallScript: version === '4' ? 'unknown' : raw['scripts'] === true,
        lockfile: lockfilePath,
      };
      const line = lines.get(key);
      if (line !== undefined) pkg.line = line;
      if (links.has(`npm:${name}@${ver}`)) {
        // Deno uses the linked folder for this name@version: nothing is fetched, no script of it runs
        pkg.source = 'link';
        pkg.resolved = 'deno.json#links';
        out.push(pkg);
        continue;
      }
      const integrity = raw['integrity'] as string | undefined;
      if (integrity !== undefined) {
        if (SRI.test(integrity)) pkg.integrity = integrity;
        else if (SHASUM.test(integrity)) pkg.integrity = shasumSri(integrity);
        else throw bad('has an integrity Deno cannot check (one sha512 or sha1 SRI, or a lower-case sha1 hex shasum)');
      }
      const tarball = raw['tarball'] as string | undefined;
      if (tarball !== undefined) {
        if (!PLAIN_URL.test(tarball)) throw bad('has a tarball that is not a plain http(s) URL');
        pkg.resolved = tarball;
        // R44: only the registry layout of this name@version is a registry entry; anything else is downloaded as is
        if (!registryLayout(tarball, name, ver)) pkg.source = 'tarball';
      }
      out.push(pkg);
    }
    return out;
  },
  refine: refineConfig,
};

/**
 * The config file Deno reads in a folder: deno.json, else deno.jsonc. Read as strict JSONC (util/jsonc.ts); a lone
 * carriage return is refused too (Deno's JSONC reader and this one could end a line comment at different places).
 */
export async function readDenoConfig(read: ReadFile, dir: string): Promise<{ file: string; doc: Record<string, unknown> } | undefined> {
  for (const name of ['deno.json', 'deno.jsonc']) {
    const file = dir === '' || dir === '.' ? name : `${dir}/${name}`;
    const text = await read(file);
    if (text === undefined) continue;
    const fail = (what: string): LockfileError => new LockfileError(`${file}: ${what}`);
    if (/\r(?!\n)|[\u2028\u2029]/.test(text)) throw fail('a carriage return without a line feed, U+2028 or U+2029 is not allowed');
    let doc: unknown;
    try {
      doc = parseJsonc(text);
    } catch (e) {
      if (e instanceof LockfileError) throw fail(e.message);
      throw e;
    }
    if (!isObj(doc)) throw fail('not an object');
    return { file, doc };
  }
  return undefined;
}

async function refineConfig(pkgs: ResolvedPackage[], read: ReadFile, lockfilePath: string): Promise<ResolvedPackage[]> {
  const dir = path.posix.dirname(lockfilePath);
  const cfg = await readDenoConfig(read, dir);
  if (cfg !== undefined) {
    const lock = cfg.doc['lock'];
    const fail = (what: string): LockfileError => new LockfileError(`${cfg.file} "lock" ${what}`);
    let where: unknown;
    if (lock === false) throw fail('turns the lockfile off: Deno resolves every dependency afresh');
    if (typeof lock === 'string') where = lock;
    else if (isObj(lock)) {
      for (const [k, v] of Object.entries(lock)) {
        if (!((k === 'path' && typeof v === 'string') || (k === 'frozen' && typeof v === 'boolean'))) throw fail('is not one Deno reads');
      }
      where = lock['path'];
    } else if (lock !== undefined && lock !== true) throw fail('is not one Deno reads');
    if (where !== undefined) {
      const w = where as string;
      // an absolute path (posix, a drive letter or a backslash) is resolved by Deno outside the project: refused
      const absolute = w.startsWith('/') || /^[A-Za-z]:/.test(w) || w.includes('\\');
      const rel = path.posix.normalize(path.posix.join(dir, w));
      if (absolute || rel !== path.posix.normalize(lockfilePath)) throw fail(`points Deno at ${quoteClip(where as string)}, not ${quoteClip(lockfilePath)}`);
    }
  }
  const linked = pkgs.filter((p) => p.source === 'link');
  if (linked.length > 0) {
    const has = (k: string): boolean => Array.isArray(cfg?.doc[k]) && (cfg!.doc[k] as unknown[]).length > 0;
    if (!has('links') && !has('patch')) {
      throw new LockfileError(`${lockfilePath} links ${quoteClip(`${linked[0]!.name}@${linked[0]!.version}`)} but deno.json has no "links": Deno would not link it`);
    }
  }
  return pkgs;
}
