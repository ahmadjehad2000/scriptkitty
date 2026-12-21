import * as path from 'node:path';
import { sha256Hex } from '../core/canonical.js';
import { UsageError, type ResolvedPackage, type Source } from '../core/model.js';
import type { ReadFile } from '../util/fsread.js';
import { hasSri } from '../registry/integrity.js';
import { parseJsonc } from '../util/jsonc.js';
import { objectKeyLines, quoteClip } from '../util/lines.js';
import { LockfileError, type LockfileAdapter } from './types.js';

// spec (observed 2026-12-21 with Bun 1.4.4 against the fake registry; evidence in the task-17 report; fixture
// test/fixtures/bun/adapter/bun.lock is real `bun install --lockfile-only` output, see its regen.ts):
// - bun.lock is JSONC read by Bun's JS lexer (R61: util/jsonc.ts). A file Bun cannot read is IGNORED: Bun warns
//   "Ignoring lockfile" and resolves every dependency afresh (without --frozen-lockfile it installs whatever the
//   registry serves now). So everything Bun refuses is a LockfileError here, never a partial read.
// - Top level: lockfileVersion (Bun 1.4.4 writes 2; reads 0, 1, 2 and more), configVersion (writes 1), workspaces
//   (path → {name, version, dependency groups}), trustedDependencies and patchedDependencies (copies of
//   package.json that Bun ignores when installing: package.json is what it obeys), overrides, catalog(s),
//   packages. Bun ignores unknown keys and keeps installing; here they are refused.
// - packages: key = install path (`dep`, `parent/dep`, scoped names keep their '/'), value = a tuple whose first
//   element is `<name>@<resolution>`; the resolution picks the tuple shape and what Bun fetches:
//     `<semver>`                [ident, registry slot, meta, integrity]  registry slot "" → Bun builds
//                               `<registry>/<name>/-/<base>-<version>.tgz` from its own config (bunfig.toml, env,
//                               .npmrc: registry/effective.ts, R57/R63); else the slot is THE tarball URL Bun
//                               downloads, whatever the config says (it must start with http:// or https://).
//                               Bun normalizes the version ("v1.1.0", "=1.1.0", "01.1.0", "1.1.0 // x" all read
//                               as 1.1.0): only a strict semver is accepted here.
//     `http(s)://…`             [ident, meta, integrity]  the URL is downloaded (remote tarball)
//     `<path>.tgz|.tar.gz`      [ident, meta, integrity]  a tarball read from disk (written without "file:")
//     `file:<path>`             [ident, meta]             a directory
//     `link:<path>`             [ident, meta]             a symlinked directory; Bun RUNS its (trusted) lifecycle
//                               scripts, so it is a local source ('file'), not a skipped 'link'
//     `workspace:<path>`        [ident]                   a workspace member (a key of `workspaces`)
//     `git+<url>#<ref>`         [ident, meta, commit]     Bun clones <url> and checks out the THIRD element; the
//                               ident's #ref is not used (R34: pinned only when that slot is 40 hex)
//     `github:<o>/<r>#<ref>`    [ident, meta, tag, integrity]  Bun downloads <GITHUB_API_URL>/repos/<o>/<r>/
//                               tarball/<ref> (the ident's ref, often a 7-char sha) and checks the integrity
//                               when it is not "" (with one, a tarball pinned by it; without, a mutable ref)
//   Bun refuses a missing integrity slot ("Missing integrity"), a non-string slot, an unparsable integrity
//   ("Unsupported or malformed integrity hash"); "" means no integrity and nothing is checked. It verifies
//   sha1/sha256/sha384/sha512 integrities of downloaded and local tarballs; with several tokens it does not
//   check them the way scriptkitty would, so only one canonical token is accepted.
// - meta: dependencies, optionalDependencies, peerDependencies, optionalPeers, os, cpu, libc, bin, binDir,
//   hasInstallScript (only ever `true`), bundled (only ever `true`). hasInstallScript is a hint Bun does not obey:
//   with it removed Bun still runs the package's scripts, so absent means 'unknown' (never false).
// - bundled: true on a nested key (`parent/dep`): Bun neither downloads the entry nor runs its scripts (the
//   files come inside the parent's tarball), so it is skipped. On a top-level key Bun ignores the flag and
//   installs the package like any other.
// - Bun keeps one package per ident (`name@resolution`): a later entry with the same ident is installed from the
//   FIRST entry's URL and integrity (observed: two `a@1.0.0` entries with different URLs, only the first URL is
//   requested, for both). Bun writes such repeats identical except for `bundled`; any other difference is refused.
// - Packages no dependency reaches are not installed; they are reported anyway (more findings, never fewer).
// - package.json#patchedDependencies (`name@version` → patch file, the file may lie outside the repository) is
//   applied at install from the repository even when bun.lock does not list it: `refine` turns every entry of a
//   patched name into a 'file' source whose content id is the patch content.

const NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
// A strict subset of semver: no `v`/`=` prefix, no whitespace, no build metadata, numeric parts of at most 15 digits.
const NUM = '(?:0|[1-9][0-9]{0,14})';
const PRE_ID = `(?:${NUM}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const SEMVER = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-${PRE_ID}(?:\\.${PRE_ID})*)?$`);
const COMMIT = /^[0-9a-f]{40}$/;
// One SRI token in the canonical form Bun writes (padded base64 of the exact digest length).
const SRI = /^(?:sha1-[A-Za-z0-9+/]{27}=|sha256-[A-Za-z0-9+/]{43}=|sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)$/;
const GITHUB = /^github:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)#([A-Za-z0-9._/-]+)$/;
const REMOTE_TARBALL = /^https?:\/\/[^\s#?\\]+\.(?:tgz|tar\.gz)$/;
const LOCAL_TARBALL = /^[^\s:#?\\]+\.(?:tgz|tar\.gz)$/;
const GIT_REPO = /^git\+[a-z][a-z0-9+.-]*:[^\s#]+$/;
// A URL whose host and path every reader splits the same way (else it is still downloaded, but only as 'tarball').
const PLAIN_URL = /^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;
const NO_CONTROL = /^[^\p{Cc}\p{Zl}\p{Zp}]*$/u;

const TOP = new Set(['lockfileVersion', 'configVersion', 'workspaces', 'trustedDependencies', 'patchedDependencies', 'overrides', 'catalog', 'catalogs', 'packages']);
const DEP_GROUPS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const WORKSPACE_FIELDS = new Set(['name', 'version', ...DEP_GROUPS, 'optionalPeers', 'bin', 'binDir']);
const META_FIELDS = new Set([...DEP_GROUPS, 'optionalPeers', 'os', 'cpu', 'libc', 'bin', 'binDir', 'hasInstallScript', 'bundled']);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrMap = (v: unknown): boolean => isObj(v) && Object.values(v).every((x) => typeof x === 'string');
const isStrList = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The package names of an install-path key (`a`, `@s/a/b`, `a/@s/b`), or undefined when it is not one. */
function keyNames(key: string): string[] | undefined {
  const parts = key.split('/');
  const names: string[] = [];
  for (let k = 0; k < parts.length; k++) {
    const name = parts[k]!.startsWith('@') ? `${parts[k]!}/${parts[++k] ?? ''}` : parts[k]!;
    if (name.length > 214 || !NAME.test(name)) return undefined;
    names.push(name);
  }
  return names.length > 0 ? names : undefined;
}

/** `name` and `resolution` of an ident `name@resolution` (Bun splits at the first '@' after the first character). */
function splitIdent(ident: string): { name: string; res: string } | undefined {
  const at = ident.indexOf('@', 1);
  if (at < 0) return undefined;
  const name = ident.slice(0, at);
  return name.length <= 214 && NAME.test(name) ? { name, res: ident.slice(at + 1) } : undefined;
}

/** True when the URL is plain and its path ends with the registry layout `/<name>/-/<basename>-<version>.tgz`. */
function registryLayout(url: string, name: string, version: string): boolean {
  if (!PLAIN_URL.test(url)) return false;
  const pathname = url.slice(url.indexOf('/', url.indexOf('//') + 2));
  return pathname.endsWith(`/${name}/-/${name.slice(name.lastIndexOf('/') + 1)}-${version}.tgz`);
}

interface Tuple {
  name: string;
  version: string;
  source: Source;
  resolved?: string;
  integrity?: string;
  commit?: string;
  meta?: Record<string, unknown>;
}

export const bunAdapter: LockfileAdapter = {
  pm: 'bun',
  filenames: ['bun.lock'],
  parse(content, lockfilePath) {
    let doc: unknown;
    try {
      doc = parseJsonc(content);
    } catch (e) {
      if (e instanceof LockfileError) throw new LockfileError(`${lockfilePath}: ${e.message}`);
      throw e;
    }
    const fail = (what: string): LockfileError => new LockfileError(`${lockfilePath}: ${what}`);
    if (!isObj(doc)) throw fail('not a lockfile object');
    for (const k of Object.keys(doc)) if (!TOP.has(k)) throw fail(`unknown top-level key ${quoteClip(k)}`);
    const lv = doc['lockfileVersion'];
    if (lv !== 1 && lv !== 2) throw fail('unsupported lockfileVersion (Bun 1.4.4 writes 1 or 2)');
    const cv = doc['configVersion'];
    if (cv !== undefined && cv !== 0 && cv !== 1) throw fail('unsupported configVersion');
    checkWorkspaces(doc['workspaces'], fail);
    const workspacePaths = new Set(Object.keys(doc['workspaces'] as object).filter((p) => p !== ''));
    if (doc['trustedDependencies'] !== undefined && !isStrList(doc['trustedDependencies'])) throw fail('invalid "trustedDependencies"');
    for (const k of ['patchedDependencies', 'overrides', 'catalog']) {
      if (doc[k] !== undefined && !isStrMap(doc[k])) throw fail(`invalid ${quoteClip(k)}`);
    }
    const catalogs = doc['catalogs'];
    if (catalogs !== undefined && !(isObj(catalogs) && Object.values(catalogs).every(isStrMap))) throw fail('invalid "catalogs"');
    const packages = doc['packages'];
    if (!isObj(packages)) throw fail('missing or invalid "packages"');

    let lines = new Map<string, number>();
    try {
      lines = objectKeyLines(content, '[');
    } catch {
      // cosmetic
    }

    const out: ResolvedPackage[] = [];
    const byIdent = new Map<string, string>();
    for (const [key, raw] of Object.entries(packages)) {
      const bad = (what: string): LockfileError => fail(`entry ${quoteClip(key)} ${what}`);
      const names = keyNames(key);
      if (names === undefined) throw bad('has an invalid key');
      const t = tuple(raw, workspacePaths, bad);
      // Bun keeps one package per ident: a later entry with the same ident is read with the FIRST entry's URL,
      // integrity and metadata. Bun writes such repeats identical but for `bundled`; anything else is refused.
      const ident = (raw as unknown[])[0] as string;
      const same = sameIdentForm(raw as unknown[]);
      const seen = byIdent.get(ident);
      if (seen === undefined) byIdent.set(ident, same);
      else if (seen !== same) throw bad(`repeats the ident ${quoteClip(ident)} of an earlier entry with a different tuple (Bun reads only the first)`);
      // C1: a bundled entry ships inside its parent's tarball, so Bun neither fetches it nor runs its scripts, but
      // only when that parent is a registry or remote tarball (verified against the real Bun 1.4.4 for each
      // parent kind). Under a workspace member Bun downloads it and runs its script; under anything else it is
      // reported too (more findings, never fewer).
      if (t.meta?.['bundled'] === true && names.length > 1 && shippedByParent(packages, names)) continue;
      const pkg: ResolvedPackage = {
        name: t.name,
        version: t.version,
        source: t.source,
        hasInstallScript: t.meta?.['hasInstallScript'] === true ? true : 'unknown',
        lockfile: lockfilePath,
      };
      if (t.resolved !== undefined) pkg.resolved = t.resolved;
      if (t.integrity !== undefined) pkg.integrity = t.integrity;
      if (t.commit !== undefined) pkg.commit = t.commit;
      const line = lines.get(key);
      if (line !== undefined) pkg.line = line;
      out.push(pkg);
    }
    return out;
  },
  refine: refinePatches,
};

/**
 * The direct parent entry (the key without its last name) resolves to a registry version or a remote tarball:
 * the parents whose tarball ships a bundled dependency. Every entry is validated on its own, so only the
 * parent's resolution is looked at here.
 */
function shippedByParent(packages: Record<string, unknown>, names: string[]): boolean {
  const parent = packages[names.slice(0, -1).join('/')];
  const ident = Array.isArray(parent) ? parent[0] : undefined;
  const id = typeof ident === 'string' ? splitIdent(ident) : undefined;
  if (id === undefined) return false;
  return SEMVER.test(id.res) || ((id.res.startsWith('http://') || id.res.startsWith('https://')) && REMOTE_TARBALL.test(id.res));
}

/** A tuple as JSON with `bundled` left out of its metadata: what two entries of one ident must share. */
function sameIdentForm(raw: unknown[]): string {
  return JSON.stringify(
    raw.map((x) => {
      if (!isObj(x) || !('bundled' in x)) return x;
      const rest: Record<string, unknown> = { ...x };
      delete rest['bundled'];
      return rest;
    }),
  );
}

function checkWorkspaces(ws: unknown, fail: (what: string) => LockfileError): void {
  if (!isObj(ws) || !isObj(ws[''])) throw fail('missing or invalid "workspaces"');
  for (const [p, w] of Object.entries(ws)) {
    const bad = (): LockfileError => fail(`invalid "workspaces" entry ${quoteClip(p)}`);
    if (!isObj(w)) throw bad();
    for (const [f, v] of Object.entries(w)) {
      if (!WORKSPACE_FIELDS.has(f)) throw bad();
      const ok = f === 'name' || f === 'version' || f === 'binDir' ? typeof v === 'string' : f === 'optionalPeers' ? isStrList(v) : isStrMap(v);
      if (!ok) throw bad();
    }
  }
}

function checkMeta(meta: unknown, bad: (what: string) => LockfileError): Record<string, unknown> {
  if (!isObj(meta)) throw bad('has invalid metadata (expected an object)');
  for (const [f, v] of Object.entries(meta)) {
    if (!META_FIELDS.has(f)) throw bad(`has an unknown metadata field ${quoteClip(f)}`);
    let ok: boolean;
    if (f === 'hasInstallScript' || f === 'bundled') ok = v === true;
    else if (f === 'os' || f === 'cpu' || f === 'libc') ok = typeof v === 'string' || isStrList(v);
    else if (f === 'optionalPeers') ok = isStrList(v);
    else if (f === 'binDir') ok = typeof v === 'string';
    else ok = isStrMap(v);
    if (!ok) throw bad(`has an invalid metadata field ${quoteClip(f)}`);
  }
  return meta;
}

/** "" → undefined; one canonical SRI token → it; anything else is refused. */
function integrityOf(v: unknown, bad: (what: string) => LockfileError): string | undefined {
  if (typeof v !== 'string') throw bad('has an invalid integrity (expected a string)');
  if (v === '') return undefined;
  if (!SRI.test(v)) throw bad('has an integrity that is not one canonical sha1/sha256/sha384/sha512 SRI');
  return v;
}

function tuple(raw: unknown, workspaces: ReadonlySet<string>, bad: (what: string) => LockfileError): Tuple {
  if (!Array.isArray(raw)) throw bad('is not an array');
  const ident = raw[0];
  if (typeof ident !== 'string') throw bad('has no ident');
  if (!NO_CONTROL.test(ident)) throw bad('has a control character in its ident');
  const id = splitIdent(ident);
  if (id === undefined) throw bad(`has an invalid ident ${quoteClip(ident)}`);
  const { name, res } = id;
  const len = (n: number): void => {
    if (raw.length !== n) throw bad(`has ${raw.length} elements; Bun writes ${n === 1 ? '1 element' : `${n} elements`} for this resolution`);
  };
  if (res.startsWith('workspace:')) {
    len(1);
    const p = res.slice('workspace:'.length);
    if (!workspaces.has(p)) throw bad(`names a workspace not in "workspaces": ${quoteClip(p)}`);
    return { name, version: res, source: 'workspace', resolved: res };
  }
  if (res.startsWith('link:') || res.startsWith('file:')) {
    len(2);
    if (res.indexOf(':') === res.length - 1) throw bad('has an empty path');
    return { name, version: res, source: 'file', resolved: res, meta: checkMeta(raw[1], bad) };
  }
  if (res.startsWith('git+')) {
    len(3);
    const hash = res.indexOf('#');
    const repo = hash < 0 ? res : res.slice(0, hash);
    if (!GIT_REPO.test(repo)) throw bad(`has an invalid git resolution ${quoteClip(res)}`);
    const meta = checkMeta(raw[1], bad);
    if (typeof raw[2] !== 'string') throw bad('has an invalid git commit slot');
    const t: Tuple = { name, version: res, source: 'git', resolved: repo, meta };
    if (COMMIT.test(raw[2])) t.commit = raw[2];
    return t;
  }
  if (res.startsWith('github:')) {
    len(4);
    const m = GITHUB.exec(res);
    if (m === null) throw bad(`has an invalid github resolution ${quoteClip(res)}`);
    const meta = checkMeta(raw[1], bad);
    if (typeof raw[2] !== 'string') throw bad('has an invalid github tag slot');
    const integrity = integrityOf(raw[3], bad);
    if (integrity !== undefined) return { name, version: res, source: 'tarball', resolved: res, integrity, meta };
    const t: Tuple = { name, version: res, source: 'git', resolved: res, meta };
    if (COMMIT.test(m[3]!)) t.commit = m[3]!;
    return t;
  }
  if (res.startsWith('http://') || res.startsWith('https://')) {
    len(3);
    if (!REMOTE_TARBALL.test(res)) throw bad(`has a remote tarball resolution that does not end in .tgz or .tar.gz: ${quoteClip(res)}`);
    const t: Tuple = { name, version: res, source: 'tarball', resolved: res, meta: checkMeta(raw[1], bad) };
    const integrity = integrityOf(raw[2], bad);
    if (integrity !== undefined) t.integrity = integrity;
    return t;
  }
  if (LOCAL_TARBALL.test(res)) {
    len(3);
    const t: Tuple = { name, version: res, source: 'file', resolved: `file:${res}`, meta: checkMeta(raw[1], bad) };
    const integrity = integrityOf(raw[2], bad);
    if (integrity !== undefined) t.integrity = integrity;
    return t;
  }
  if (!SEMVER.test(res)) throw bad(`has a resolution Bun does not read as written: ${quoteClip(res)}`);
  len(4);
  const slot = raw[1];
  if (typeof slot !== 'string' || (slot !== '' && !slot.startsWith('http://') && !slot.startsWith('https://'))) {
    throw bad('has a registry slot Bun cannot download from (expected "" or an http(s) URL)');
  }
  if (!NO_CONTROL.test(slot) || slot.includes(' ')) throw bad('has a registry slot Bun cannot download from (expected "" or an http(s) URL)');
  const meta = checkMeta(raw[2], bad);
  const t: Tuple = { name, version: res, source: 'registry', meta };
  const integrity = integrityOf(raw[3], bad);
  if (integrity !== undefined) t.integrity = integrity;
  if (slot !== '') {
    t.resolved = slot;
    // R44: registry only for the registry layout; the engine then checks the registry (R57/R59)
    if (!registryLayout(slot, name, res)) t.source = 'tarball';
  }
  return t;
}

/**
 * Bun applies package.json#patchedDependencies (the only copy it obeys) from the repository at install: every
 * entry of a patched name becomes a 'file' source bound to the patch content (R58 content id), so a patch that
 * adds or changes install code is never fingerprinted from the unpatched tarball. Matching is by name, for every
 * version (Bun patches only the version in the key: more findings, never fewer).
 */
async function refinePatches(pkgs: ResolvedPackage[], read: ReadFile, lockfilePath: string): Promise<ResolvedPackage[]> {
  const dir = path.posix.dirname(lockfilePath);
  const at = (rel: string): string => (dir === '.' ? rel : `${dir}/${rel}`);
  const where = at('package.json');
  const text = await read(where);
  if (text === undefined) return pkgs;
  let doc: unknown;
  try {
    doc = parseJsonc(text);
  } catch (e) {
    if (e instanceof LockfileError) throw new LockfileError(`${where}: ${e.message}`);
    throw e;
  }
  const pd = isObj(doc) ? doc['patchedDependencies'] : undefined;
  if (pd === undefined) return pkgs;
  if (!isObj(pd)) throw new LockfileError(`${where}: invalid "patchedDependencies"`);
  const patches = new Map<string, { file: string; hash: string }[]>();
  for (const [key, file] of Object.entries(pd)) {
    const at1 = key.indexOf('@', 1);
    const name = at1 < 0 ? key : key.slice(0, at1);
    if (typeof file !== 'string' || file === '' || name.length > 214 || !NAME.test(name)) {
      throw new LockfileError(`${where}: invalid "patchedDependencies" entry ${quoteClip(key)}`);
    }
    let patch: string | undefined;
    try {
      patch = await read(at(file));
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
    }
    if (patch === undefined) throw new LockfileError(`${where}: patch file ${quoteClip(file)} cannot be read from the repository`);
    if (patch.includes('\ufffd')) throw new LockfileError(`${where}: patch file ${quoteClip(file)} has U+FFFD (invalid UTF-8)`);
    const list = patches.get(name) ?? [];
    list.push({ file, hash: sha256Hex(patch) });
    patches.set(name, list);
  }
  return pkgs.map((p) => {
    const list = patches.get(p.name);
    if (list === undefined || p.source === 'workspace') return p;
    const out: ResolvedPackage = {
      ...p,
      source: 'file',
      hasInstallScript: 'unknown',
      contentId: `patch:${list.length === 1 ? list[0]!.hash : sha256Hex(list.map((x) => x.hash).sort().join('\n'))}`,
      registryNote: `patched at install by ${list.map((x) => quoteClip(x.file)).join(', ')} (package.json#patchedDependencies)`,
    };
    // C4: without an SRI the bytes Bun patches come from whatever registry its config names; nothing pins them
    if (!hasSri(p.integrity)) out.unpinnable = 'patched, and no SRI integrity in the lockfile pins the bytes the patch applies to';
    return out;
  });
}
