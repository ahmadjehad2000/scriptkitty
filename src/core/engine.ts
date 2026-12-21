/**
 * The check/init engine: lockfiles → packages → fingerprints → findings.
 *
 * - Head: every detected lockfile (or only `lockfile`), packages concatenated, each keeping its own
 *   `lockfile`, each refined by its adapter with the tree beside it (Bun: package.json#patchedDependencies).
 *   Pins come from the head `scriptkitty.lock.json`.
 * - Approvals (R36): with a base, only PM approvals present on both base and head (name + PM)
 *   count, so a PR cannot approve its own install script; without a base, the head's.
 * - Analysed on head (R37): every entry except link/workspace (the project itself); pinned and
 *   approved names always with deep semantics, on the base too.
 * - Base (R39, when given): lockfiles detected on the base itself and pooled; none at all means an
 *   empty base (everything is new), never "no base". The base is always read, so an unreachable
 *   base ref always fails. Base packages are analysed only for names whose head entry was
 *   fingerprinted and has no registry pin: the PM-approved comparison and the NEW_SCRIPTED /
 *   PENDING / R31 decisions need base digests, pinned names never do.
 * - Local shadows (R51/R52): an entry whose `localShadow` directory has a package.json in the same tree as
 *   its lockfile (head tree for head, base tree for base), matched as macOS and Windows match names,
 *   becomes a `file` entry before anything else.
 */
import * as path from 'node:path';
import { readApprovals } from '../approvals/index.js';
import { BinaryLockfileError, detectLockfiles } from '../lockfiles/detect.js';
import { LockfileError, NoLockfileError, type LockfileAdapter } from '../lockfiles/types.js';
import type { RegistryClient } from '../registry/client.js';
import { hasSri } from '../registry/integrity.js';
import { pmInstallRedirect, pmRegistryFor, pmTarballUrl, sameRegistry, underRegistry, type MachineRegistryConfig, type RegistryOf } from '../registry/effective.js';
import type { DirEntry, ReadFile } from '../util/fsread.js';
import { quoteClip } from '../util/lines.js';
import { isObj, parseStrictYaml } from '../util/yamlstrict.js';
import { VERSION } from '../version.js';
import { diff } from './diff.js';
import { analyzeAll } from './fingerprinter.js';
import {
  UsageError,
  type Analyzed,
  type FindingKind,
  type PmApproval,
  type PmId,
  type Report,
  type ResolvedPackage,
} from './model.js';
import { addPin, emptyPins, isDigestPinned, isSourcePinned, parsePins, PIN_FILENAME, type PinFile } from './pins.js';

export type Exists = (relPath: string) => Promise<boolean>;

export interface CheckOptions {
  head: ReadFile;
  headExists: Exists;
  base?: ReadFile;
  /** Lockfile detection on the base; defaults to "`base` can read it". */
  baseExists?: Exists;
  client: RegistryClient;
  /** Analyse only this detected lockfile. */
  lockfile?: string;
  /** Download every registry tarball, ignoring lockfile and manifest script hints. */
  deep?: boolean;
  /** R57: env and user config the package managers read too (default: none). */
  machine?: MachineRegistryConfig;
}

export interface InitOptions {
  head: ReadFile;
  headExists: Exists;
  client: RegistryClient;
  now: Date;
  deep?: boolean;
  machine?: MachineRegistryConfig;
}

interface HeadState {
  lockfiles: { path: string; adapter: LockfileAdapter }[];
  pkgs: ResolvedPackage[];
  approvals: PmApproval[];
  pins: PinFile;
}

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

async function loadHead(o: { head: ReadFile; headExists: Exists; lockfile?: string; client: RegistryClient; machine?: MachineRegistryConfig }): Promise<HeadState> {
  let found = await detectLockfiles(o.head, o.headExists);
  if (o.lockfile !== undefined) {
    const want = o.lockfile;
    const all = found.map((l) => l.path);
    found = found.filter((l) => l.path === want);
    if (found.length === 0) {
      throw new UsageError(`lockfile ${quoteClip(want)} not found; detected: ${all.map((p) => quoteClip(p)).join(', ')}`);
    }
  }
  const pkgs = await applyInstallRedirects(
    await resolveEffectiveRegistries(await resolveLocalShadows(await parseAll(found, o.head), o.head), found, o.head, o.client, o.machine),
    found,
    o.head,
    o.machine,
  );
  const approvals = await readApprovals(pmsOf(found), o.head);
  const pinText = await o.head(PIN_FILENAME);
  const pins = pinText === undefined ? emptyPins() : parsePins(pinText);
  return { lockfiles: found.map(({ path, adapter }) => ({ path, adapter })), pkgs, approvals, pins };
}

/** Each lockfile parsed by its adapter, then refined with the tree the package manager reads beside it. */
async function parseAll(found: { path: string; adapter: LockfileAdapter; content: string }[], read: ReadFile): Promise<ResolvedPackage[]> {
  const out: ResolvedPackage[] = [];
  for (const l of found) {
    const pkgs = l.adapter.parse(l.content, l.path);
    out.push(...(l.adapter.refine === undefined ? pkgs : await l.adapter.refine(pkgs, read, l.path)));
  }
  return out;
}

/**
 * R52 fold: how macOS (case-insensitive, normalization-insensitive, default-ignorable code points ignored) and
 * Windows (case-insensitive by upper-casing, trailing dots and spaces dropped) compare one path segment.
 * Upper-casing first folds ı (U+0131) and ſ (U+017F) onto i and s as NTFS's upcase table and APFS do; folding
 * more names together than a file system does only adds lookups that hit. Linear in the input (B1): the trailing
 * strip is an index loop, never a backtracking regex.
 */
function fold(s: string): string {
  // M1: default-ignorables go first, so one between a base and its combining mark cannot block NFC composition
  const t = s.replace(/\p{Default_Ignorable_Code_Point}/gu, '').normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
  let e = t.length;
  while (e > 0 && (t[e - 1] === '.' || t[e - 1] === ' ')) e--;
  return t.slice(0, e);
}
const PACKAGE_JSON = 'package.json';
/** B3: a Windows 8.3 short name (`KITTY-~1`) can name any long directory, so it is never looked up. */
const SHORT_NAME = /~[0-9]/;
/** B3: longer than any path a file system resolves; counted as shadowed without a lookup. */
const MAX_SHADOW_DIR = 4096;

/** A directory listing grouped by folded name (m1: each entry is folded once per listing). */
type FoldedListing = Map<string, DirEntry[]>;

/**
 * R51/R52: the package manager installs `<dir>` instead of an entry when `<dir>/package.json` exists (Yarn 1's
 * normalizeRange turns the range into `file:<dir>`), and yarn on macOS or Windows finds it case- and
 * normalization-insensitively, ignoring trailing dots and spaces. Each `localShadow` dir, relative to the
 * lockfile's directory, is walked segment by segment with `read.list` (the listing of the tree the lockfile
 * came from): an entry fold-equal to the segment is followed when it is a directory, and a fold-equal
 * `package.json` of any kind in the last one is a hit. A hit makes the entry `source: 'file'`,
 * `resolved: file:<dir>` (no integrity or commit: nothing in the lockfile pins it), keeping only the
 * shadowing dirs in `localShadow`; a miss drops the field. Counted as a hit without further checks (yarn
 * would still read it from disk, and a false hit only adds a finding): a dir the reader cannot look up
 * safely (outside the root, absolute, backslash, NUL, a segment that folds to nothing), a dir with a Windows
 * 8.3 short-name segment or longer than 4096 chars (B3), a fold-equal entry that is neither a directory nor
 * a file (a symlink), a listing the reader refuses (UsageError), and a reader without `list`.
 */
async function resolveLocalShadows(pkgs: ResolvedPackage[], read: ReadFile): Promise<ResolvedPackage[]> {
  const list = read.list;
  const listings = new Map<string, Promise<FoldedListing | undefined | 'refused'>>();
  const listing = (rel: string): Promise<FoldedListing | undefined | 'refused'> => {
    let l = listings.get(rel);
    if (l === undefined) {
      l = list!(rel).then(
        (entries) => {
          if (entries === undefined) return undefined;
          const byFold: FoldedListing = new Map();
          for (const e of entries) {
            const k = fold(e.name);
            const same = byFold.get(k);
            if (same === undefined) byFold.set(k, [e]);
            else same.push(e);
          }
          return byFold;
        },
        (e: unknown) => {
          if (e instanceof UsageError) return 'refused' as const;
          throw e;
        },
      );
      listings.set(rel, l);
    }
    return l;
  };
  const walk = async (rel: string, segs: string[], i: number): Promise<boolean> => {
    const entries = await listing(rel);
    if (entries === 'refused') return true;
    if (entries === undefined) return false;
    if (i === segs.length) return entries.has(PACKAGE_JSON);
    for (const e of entries.get(fold(segs[i]!)) ?? []) {
      if (e.kind === 'file') continue;
      if (e.kind === 'other') return true;
      if (await walk(rel === '' ? e.name : `${rel}/${e.name}`, segs, i + 1)) return true;
    }
    return false;
  };
  const shadowed = async (lockfile: string, dir: string): Promise<boolean> => {
    if (dir.length > MAX_SHADOW_DIR || SHORT_NAME.test(dir)) return true;
    const rel = path.posix.join(path.posix.dirname(lockfile), dir);
    if (dir.includes('\\') || dir.includes('\0') || path.posix.isAbsolute(dir) || rel === '..' || rel.startsWith('../')) return true;
    if (list === undefined) return true;
    const segs = rel === '.' ? [] : rel.split('/');
    if (segs.some((g) => fold(g) === '')) return true;
    return walk('', segs, 0);
  };
  return Promise.all(
    pkgs.map(async (pkg) => {
      if (pkg.localShadow === undefined) return pkg;
      const hits: string[] = [];
      for (const dir of pkg.localShadow) if (await shadowed(pkg.lockfile, dir)) hits.push(dir);
      if (hits.length === 0) {
        const plain = { ...pkg };
        delete plain.localShadow;
        return plain;
      }
      const file: ResolvedPackage = {
        name: pkg.name,
        version: pkg.version,
        source: 'file',
        resolved: `file:${hits[0]!}`,
        hasInstallScript: 'unknown',
        lockfile: pkg.lockfile,
        localShadow: hits,
      };
      if (pkg.line !== undefined) file.line = pkg.line;
      return file;
    }),
  );
}

/**
 * R57/R59: what the package manager fetches for a registry entry, against what scriptkitty fetches. Head entries
 * only, with the head tree's config (the install under review runs with it):
 * - an SRI `integrity`: unchanged (both sides check the same bytes, whichever registry serves them);
 * - npm, pnpm, Yarn classic without one: `tarball`, unconditionally (R59: npm's replace-registry-host and Yarn 1's
 *   host rewrites move even a lockfile URL to whatever registry the config names);
 * - otherwise (Yarn Berry, Bun, Deno), no lockfile URL: the package manager's registry for the name
 *   (registry/effective.ts) must be the one
 *   scriptkitty fetches from (`client.registryFor`); otherwise, or when it cannot be told, the entry becomes a
 *   `tarball` whose `resolved` is the package manager's URL (no fetch; UNVERIFIABLE unless source-pinned);
 * - a lockfile URL (C2: Yarn Berry `__archiveUrl`, verified by nothing scriptkitty can check): registry only when
 *   the URL lies under the registry both use; otherwise `tarball`.
 * Exported for the differential tests; `read` is the tree whose config the package manager reads.
 */
/** R59: package managers whose registry entries scriptkitty trusts only with an SRI integrity. */
const SRI_ONLY: ReadonlySet<PmId> = new Set(['npm', 'pnpm', 'yarn-classic']);

export async function resolveEffectiveRegistries(
  pkgs: ResolvedPackage[],
  lockfiles: { path: string; adapter: LockfileAdapter }[],
  read: ReadFile,
  client: RegistryClient,
  machine: MachineRegistryConfig | undefined,
): Promise<ResolvedPackage[]> {
  const pmOf = new Map(lockfiles.map((l) => [l.path, l.adapter.pm] as const));
  const lookups = new Map<PmId, Promise<RegistryOf>>();
  const lookup = (pm: PmId): Promise<RegistryOf> => {
    let l = lookups.get(pm);
    if (l === undefined) {
      l = pmRegistryFor(pm, read, machine);
      lookups.set(pm, l);
    }
    return l;
  };
  return Promise.all(
    pkgs.map(async (pkg) => {
      if (pkg.source !== 'registry') return pkg;
      const pm = pmOf.get(pkg.lockfile);
      // R59: an SRI integrity pins the bytes for both the package manager and scriptkitty
      if (pm === undefined || hasSri(pkg.integrity)) return pkg;
      if (SRI_ONLY.has(pm)) {
        // R59: without one, npm (replace-registry-host), pnpm and Yarn 1 (host rewrites) may fetch other bytes
        const out: ResolvedPackage = { ...pkg, source: 'tarball', registryNote: `no SRI integrity in the lockfile: ${pm} may fetch it from any registry its config names` };
        return out;
      }
      const ours = client.registryFor(pkg.name);
      const theirs = (await lookup(pm))(pkg.name);
      let note: string;
      let resolved = pkg.resolved;
      if (pkg.resolved === undefined) {
        if (theirs !== undefined && sameRegistry(theirs, ours)) return pkg;
        if (theirs !== undefined) resolved = pmTarballUrl(pm, theirs, pkg.name, pkg.version);
        note =
          theirs === undefined
            ? `cannot tell which registry ${pm} fetches it from`
            : `${pm} fetches it from ${quoteClip(theirs)}, not from the registry scriptkitty checks (${quoteClip(ours)})`;
      } else {
        if (theirs !== undefined && underRegistry(pkg.resolved, theirs, ours)) return pkg;
        note = `its lockfile URL is not under the registry both ${pm} and scriptkitty use`;
      }
      const out: ResolvedPackage = { ...pkg, source: 'tarball', registryNote: note };
      if (resolved === undefined) delete out.resolved;
      else out.resolved = resolved;
      return out;
    }),
  );
}

/**
 * R67: when the head tree points a package manager's cache, store or global dir somewhere it can fill
 * (pmInstallRedirect), every entry of that package manager is UNVERIFIABLE and cannot be pinned: what it installs
 * is whatever the redirected directory holds. Workspace and link entries are the repository's own code.
 */
async function applyInstallRedirects(
  pkgs: ResolvedPackage[],
  lockfiles: { path: string; adapter: LockfileAdapter }[],
  read: ReadFile,
  machine: MachineRegistryConfig | undefined,
): Promise<ResolvedPackage[]> {
  const why = new Map<string, string | undefined>();
  for (const l of lockfiles) why.set(l.path, await pmInstallRedirect(l.adapter.pm, read, machine));
  return pkgs.map((pkg) => {
    const note = why.get(pkg.lockfile);
    if (note === undefined || pkg.source === 'workspace' || pkg.source === 'link') return pkg;
    const out: ResolvedPackage = { ...pkg, unpinnable: note, registryNote: pkg.registryNote === undefined ? note : `${pkg.registryNote}; ${note}` };
    if (out.source === 'registry') out.source = 'tarball';
    return out;
  });
}

/**
 * R67/R67b (Yarn Berry, runCheck with a base only): Yarn installs a registry entry from its cache zip when one is
 * there, checked against the lockfile checksum only (and not even that under a non-default checksumBehavior),
 * and runs an unplugged package from the files in pnpUnpluggedFolder. None of these is the registry tarball
 * scriptkitty fingerprints. A head yarn-berry registry entry becomes UNVERIFIABLE (a `tarball` whose ref is its
 * locator; the source pin binds the checksum, R58) when
 * - a base yarn-berry entry has the same locator (name, version and URL) but none has its checksum (contentId);
 * - no base entry has its locator, and Yarn's effective cache folder in the head holds a zip named for it;
 * - checksumBehavior is set to anything but `throw` and that folder holds a zip named for it;
 * - pnpUnpluggedFolder (default `.yarn/unplugged`) holds a directory named for it.
 * The effective cache folder: enableGlobalCache false → cacheFolder (default `.yarn/cache`); otherwise
 * `<globalFolder>/cache` when globalFolder is set, and no folder in the repository when it is not. A .yarnrc.yml
 * that cannot be read, a folder that cannot be told (absolute, `${ENV}`, `..`, a tree that cannot be listed) and
 * an unplugged directory named for no package make every Berry registry entry UNVERIFIABLE.
 */
async function applyBerryCache(
  pkgs: ResolvedPackage[],
  lockfiles: { path: string; adapter: LockfileAdapter }[],
  read: ReadFile,
  base: ResolvedPackage[],
): Promise<ResolvedPackage[]> {
  const berry = new Set(lockfiles.filter((l) => l.adapter.pm === 'yarn-berry').map((l) => l.path));
  if (berry.size === 0) return pkgs;
  const locator = (p: ResolvedPackage): string => JSON.stringify([p.name, p.version, p.resolved ?? null]);
  const baseIds = new Map<string, Set<string | undefined>>();
  for (const p of base) {
    if (p.source !== 'registry' && p.source !== 'tarball') continue;
    const k = locator(p);
    const ids = baseIds.get(k) ?? new Set<string | undefined>();
    ids.add(p.contentId);
    baseIds.set(k, ids);
  }
  const slug = (name: string): string => `${name.replace('/', '-').toLowerCase()}-`;
  const berryNames = [...new Set(pkgs.filter((p) => berry.has(p.lockfile)).map((p) => p.name))];
  const cfg = await berryConfig(read);
  let all: string | undefined;
  let zips: string[] = [];
  const unplugged = new Map<string, string>(); // package name → unplugged directory
  if (typeof cfg === 'string') all = cfg;
  else {
    if (cfg.cache !== undefined) {
      const z = await listNames(read, cfg.cache);
      if (z === 'unknown') all = `cannot tell whether Yarn installs it from a committed cache zip (${quoteClip(cfg.cache)} cannot be listed)`;
      else zips = z.filter((d) => d.name.toLowerCase().endsWith('.zip')).map((d) => d.name.toLowerCase());
    }
    const u = await listNames(read, cfg.unplugged);
    if (u === 'unknown') all ??= `cannot tell what Yarn runs from its unplugged folder (${quoteClip(cfg.unplugged)} cannot be listed)`;
    else {
      for (const d of u) {
        if (d.kind === 'file') continue;
        const owners = berryNames.filter((n) => d.name.toLowerCase().startsWith(slug(n)));
        if (owners.length === 0) all ??= `committed files under Yarn's unplugged folder ${quoteClip(`${cfg.unplugged}/${d.name}`)} belong to no package scriptkitty can name`;
        for (const n of owners) unplugged.set(n, `${cfg.unplugged}/${d.name}`);
      }
    }
  }
  const out: ResolvedPackage[] = [];
  for (const pkg of pkgs) {
    if (!berry.has(pkg.lockfile) || pkg.source !== 'registry') {
      out.push(pkg);
      continue;
    }
    let note = all;
    const hasZip = zips.some((n) => n.startsWith(slug(pkg.name)));
    const ids = baseIds.get(locator(pkg));
    const where = typeof cfg === 'string' ? '' : (cfg.cache ?? '');
    if (note !== undefined) note = `${note}; Yarn Berry entries are not checked against the registry`;
    else if (unplugged.has(pkg.name)) note = `committed files under Yarn's unplugged folder ${quoteClip(unplugged.get(pkg.name)!)}: Yarn runs those, not the registry tarball`;
    else if (ids !== undefined && !ids.has(pkg.contentId)) {
      note = `its Yarn checksum ${quoteClip(pkg.contentId ?? '(none)')} differs from the base entry of the same version: Yarn installs the cache zip that checksum names, which scriptkitty cannot compare with the registry`;
    } else if (hasZip && typeof cfg !== 'string' && cfg.checksumBehavior !== undefined) {
      note = `a committed Yarn cache zip for it is in ${quoteClip(where)} and .yarnrc.yml sets checksumBehavior ${quoteClip(cfg.checksumBehavior)}: Yarn may install that zip unchecked`;
    } else if (hasZip && ids === undefined) note = `a committed Yarn cache zip for it is in ${quoteClip(where)}: Yarn installs that zip, not the registry tarball`;
    if (note === undefined) {
      out.push(pkg);
      continue;
    }
    out.push({ ...pkg, source: 'tarball', resolved: pkg.resolved ?? `${pkg.name}@npm:${pkg.version}`, registryNote: note });
  }
  return out;
}

/** The entries of a tree directory; [] when it does not exist; 'unknown' when it cannot be listed. */
async function listNames(read: ReadFile, dir: string): Promise<DirEntry[] | 'unknown'> {
  if (read.list === undefined) return 'unknown';
  try {
    return (await read.list(dir)) ?? [];
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    return 'unknown';
  }
}

interface BerryConfig {
  /** Yarn's effective cache folder when it lies in the tree, relative to the root; undefined when it does not. */
  cache?: string;
  /** checksumBehavior when set to anything but the default `throw`. */
  checksumBehavior?: string;
  unplugged: string;
}

/**
 * R67b: where the head .yarnrc.yml puts Yarn's cache and unplugged folders, and its checksumBehavior. A string is
 * why it cannot be told (every Berry entry is then UNVERIFIABLE).
 */
async function berryConfig(read: ReadFile): Promise<BerryConfig | string> {
  const text = await read('.yarnrc.yml');
  let rc: Record<string, unknown> = {};
  if (text !== undefined) {
    let doc: unknown;
    try {
      doc = parseStrictYaml(text, { failsafe: true, yarnSubset: true, sequences: true, singleQuotes: true });
    } catch {
      return 'cannot tell where Yarn caches packages (.yarnrc.yml cannot be read)';
    }
    if (isObj(doc)) rc = doc;
    else if (doc !== null && doc !== undefined && doc !== '') return 'cannot tell where Yarn caches packages (.yarnrc.yml is not a map)';
  }
  const folder = (key: string, dflt: string | undefined): string | undefined | false => {
    const v = rc[key];
    if (v === undefined) return dflt;
    if (typeof v !== 'string' || v.includes('$') || v.startsWith('/') || v.startsWith('~') || v.includes('\\') || /^[A-Za-z]:/.test(v)) return false;
    const parts = v.split('/').filter((x) => x !== '' && x !== '.');
    return parts.some((x) => x === '..') ? false : parts.join('/');
  };
  const bad = (key: string): string => `cannot tell where Yarn caches packages (.yarnrc.yml ${key} is ${quoteClip(String(rc[key]))})`;
  const g = rc['enableGlobalCache'];
  const globalCache = g === undefined || g === 'true' || g === '1' ? true : g === 'false' || g === '0' ? false : undefined;
  if (globalCache === undefined) return bad('enableGlobalCache');
  const out: BerryConfig = { unplugged: '.yarn/unplugged' };
  if (globalCache) {
    const gf = folder('globalFolder', undefined);
    if (gf === false) return bad('globalFolder');
    if (gf !== undefined) out.cache = gf === '' ? 'cache' : `${gf}/cache`;
  } else {
    const cf = folder('cacheFolder', '.yarn/cache');
    if (cf === false) return bad('cacheFolder');
    out.cache = cf;
  }
  const u = folder('pnpUnpluggedFolder', '.yarn/unplugged');
  if (u === false) return bad('pnpUnpluggedFolder');
  out.unplugged = u ?? '.yarn/unplugged';
  const cb = rc['checksumBehavior'];
  if (cb !== undefined && cb !== 'throw') out.checksumBehavior = typeof cb === 'string' ? cb : '(not a string)';
  return out;
}

const pmsOf = (ls: { adapter: LockfileAdapter }[]): PmId[] => [...new Set(ls.map((l) => l.adapter.pm))];

const baseLockfileError = (e: unknown): unknown => (e instanceof LockfileError ? new LockfileError(`base ref: ${e.message}`) : e);

/**
 * R39: base lockfiles are detected on the base itself (each parsed by its own adapter, all packages
 * pooled; diff matches by name), so a lockfile or PM switch does not empty the base. No lockfile at
 * all → empty base; a binary-only bun.lockb is skipped (its PM contributes nothing). With `lockfile`, the base's lockfile at that path is used when it has one.
 */
async function loadBase(o: CheckOptions, base: ReadFile, h: HeadState): Promise<{ pkgs: ResolvedPackage[]; approvals: PmApproval[]; pmOf: Map<string, PmId> }> {
  const exists = o.baseExists ?? (async (rel: string) => (await base(rel)) !== undefined);
  let found: Awaited<ReturnType<typeof detectLockfiles>>;
  try {
    found = await detectLockfiles(base, exists);
  } catch (e) {
    if (!(e instanceof NoLockfileError || e instanceof BinaryLockfileError)) throw baseLockfileError(e);
    found = [];
    if (e instanceof BinaryLockfileError) {
      // A base with only bun.lockb (e.g. the PR migrating to bun.lock) has no readable Bun
      // lockfile: use its other lockfiles, if any.
      try {
        found = await detectLockfiles(base, async (rel) => rel !== 'bun.lockb' && (await exists(rel)));
      } catch (e2) {
        if (!(e2 instanceof NoLockfileError)) throw baseLockfileError(e2);
      }
    }
  }
  if (o.lockfile !== undefined && found.some((l) => l.path === o.lockfile)) found = found.filter((l) => l.path === o.lockfile);
  let pkgs: ResolvedPackage[];
  try {
    pkgs = await parseAll(found, base);
  } catch (e) {
    throw baseLockfileError(e);
  }
  pkgs = await resolveLocalShadows(pkgs, base);
  const pmOf = new Map(found.map((l) => [l.path, l.adapter.pm] as const));
  try {
    return { pkgs, approvals: await readApprovals(pmsOf(h.lockfiles), base), pmOf };
  } catch (e) {
    throw e instanceof UsageError ? new UsageError(`base ref: ${e.message}`) : e;
  }
}

/**
 * R37: names with a registry pin or an effective PM approval are always analysed with deep
 * semantics, on head and base alike: an approved name must never escape fingerprinting (or look
 * script-free in the base) because a lockfile or manifest says it has no install script.
 */
function approvedDeep(deep: boolean, pins: PinFile, approvals: PmApproval[]): (p: ResolvedPackage) => boolean {
  const approved = new Set(approvals.map((a) => a.name));
  return (p) => deep || has(pins.registry, p.name) || approved.has(p.name);
}

/** analyzeAll over `pkgs`, deep where `deepFor` says so: one Analyzed per entry, in input order. */
async function analyzeSplit(
  pkgs: ResolvedPackage[],
  client: RegistryClient,
  deepFor: (p: ResolvedPackage) => boolean,
): Promise<Analyzed[]> {
  const [deepRun, plainRun] = await Promise.all([
    analyzeAll(pkgs, client, deepFor, { deep: true }),
    analyzeAll(pkgs, client, (p) => !deepFor(p), { deep: false }),
  ]);
  let d = 0;
  let n = 0;
  return pkgs.map((p) => (deepFor(p) ? deepRun[d++]! : plainRun[n++]!));
}

/** Every head entry except link/workspace (script-free hints cost no network). */
const analyzeHead = (pkgs: ResolvedPackage[], client: RegistryClient, deepFor: (p: ResolvedPackage) => boolean): Promise<Analyzed[]> =>
  analyzeSplit(
    pkgs.filter((p) => p.source !== 'link' && p.source !== 'workspace'),
    client,
    deepFor,
  );

/** Base digests are needed only for registry names fingerprinted on head without a registry pin. */
function analyzeBase(
  pkgs: ResolvedPackage[],
  head: Analyzed[],
  pins: PinFile,
  client: RegistryClient,
  deepFor: (p: ResolvedPackage) => boolean,
): Promise<Analyzed[]> {
  const need = new Set(
    head.filter((a) => a.pkg.source === 'registry' && a.fp !== undefined && !has(pins.registry, a.pkg.name)).map((a) => a.pkg.name),
  );
  return analyzeSplit(
    pkgs.filter((p) => p.source === 'registry' && need.has(p.name)),
    client,
    deepFor,
  );
}

const uniqueIds = (pkgs: ResolvedPackage[]): number => new Set(pkgs.map((p) => `${p.name}@${p.version}`)).size;

export async function runCheck(o: CheckOptions): Promise<Report> {
  const h = await loadHead(o);
  let approvals = h.approvals;
  let basePkgs: ResolvedPackage[] | undefined;
  let baseBerry: ResolvedPackage[] | undefined;
  if (o.base !== undefined) {
    const b = await loadBase(o, o.base, h);
    basePkgs = b.pkgs;
    baseBerry = b.pkgs.filter((p) => b.pmOf.get(p.lockfile) === 'yarn-berry');
    // R36: a PR cannot approve its own install scripts; only approvals the base already had count.
    approvals = h.approvals.filter((a) => b.approvals.some((x) => x.name === a.name && x.pm === a.pm));
  }
  // R67b: Berry's committed-artifact rules need a base; without one the lockfile alone decides (as for approve
  // and init, so their pins match)
  if (baseBerry !== undefined) h.pkgs = await applyBerryCache(h.pkgs, h.lockfiles, o.head, baseBerry);
  const deepFor = approvedDeep(o.deep === true, h.pins, approvals);
  const analyzed = await analyzeHead(h.pkgs, o.client, deepFor);
  const base = basePkgs === undefined ? undefined : await analyzeBase(basePkgs, analyzed, h.pins, o.client, deepFor);
  const findings = diff({ head: analyzed, ...(base !== undefined ? { base } : {}), pins: h.pins, pmApprovals: approvals });
  const count = (k: FindingKind): number => findings.filter((f) => f.kind === k).length;
  return {
    schemaVersion: 1,
    tool: { name: 'scriptkitty', version: VERSION },
    lockfiles: h.lockfiles.map((l) => ({ path: l.path, pm: l.adapter.pm })),
    summary: {
      // Workspace members and the links to them are the project itself, not dependencies.
      deps: uniqueIds(h.pkgs.filter((p) => p.source !== 'link' && p.source !== 'workspace')),
      scripted: uniqueIds(analyzed.filter((a) => a.scripted === true).map((a) => a.pkg)),
      changed: count('CHANGED_APPROVED'),
      new: count('NEW_SCRIPTED'),
      unverifiable: count('UNVERIFIABLE'),
      pending: count('PENDING'),
      incomplete: count('INCOMPLETE'),
    },
    findings,
  };
}

export interface AnalyzeNamesOptions {
  head: ReadFile;
  headExists: Exists;
  client: RegistryClient;
  names: readonly string[];
  machine?: MachineRegistryConfig;
}

/**
 * For `approve` and `explain`: the head entries (except link/workspace) whose name is in `names`,
 * in lockfile order, each analysed with deep semantics (the tarball is always fingerprinted, never
 * trusting a lockfile or manifest hint), plus the head pin file. Other entries cost no network.
 */
export async function analyzeNames(o: AnalyzeNamesOptions): Promise<{ analyzed: Analyzed[]; pins: PinFile }> {
  const h = await loadHead(o);
  const want = new Set(o.names);
  const analyzed = await analyzeHead(
    h.pkgs.filter((p) => want.has(p.name)),
    o.client,
    () => true,
  );
  return { analyzed, pins: h.pins };
}

/**
 * Bootstrap pins from the package manager's own approvals, keeping existing pins. Each scripted
 * PM-approved registry entry is pinned by digest, each PM-approved git/tarball/file entry by
 * commit or integrity. A name that already has a pin (registry or source) never gets another
 * digest or ref here. Everything else
 * that may run install-time code and is not already pinned is returned as pending, including
 * entries that cannot be pinned (mutable git ref, incomplete analysis); one such entry never aborts.
 */
export async function runInit(o: InitOptions): Promise<{ pins: PinFile; pending: Analyzed[] }> {
  const h = await loadHead(o);
  const analyzed = await analyzeHead(h.pkgs, o.client, approvedDeep(o.deep === true, h.pins, h.approvals));
  const approved = new Set(h.approvals.map((a) => a.name));
  let pins = h.pins;
  const pending: Analyzed[] = [];
  for (const a of analyzed) {
    const { pkg } = a;
    let pinnable: boolean;
    if (pkg.source === 'registry') {
      if (a.fp === undefined && a.scripted === false && a.incomplete === undefined) continue;
      if (a.fp !== undefined && isDigestPinned(pins, pkg.name, a.fp.digest)) continue;
      // R38: a name the input pin file already pins gets new digests only through review, never init.
      pinnable = a.fp !== undefined && !has(h.pins.registry, pkg.name);
    } else {
      if (isSourcePinned(pins, pkg)) continue;
      pinnable = !has(pins.sources, pkg.name);
    }
    if (pinnable && approved.has(pkg.name)) {
      try {
        pins = addPin(pins, a, o.now);
        continue;
      } catch (e) {
        if (!(e instanceof UsageError)) throw e;
      }
    }
    pending.push(a);
  }
  return { pins, pending };
}
