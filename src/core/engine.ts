/**
 * The check/init engine: lockfiles → packages → fingerprints → findings.
 *
 * - Head: every detected lockfile (or only `lockfile`), packages concatenated, each keeping its own
 *   `lockfile`, each refined by its adapter with the tree beside it (Bun: package.json#patchedDependencies).
 *   Pins come from the head `scriptkitty.lock.json`.
 * - Approvals (R36): with a base, only PM approvals present on both base and head (name + PM)
 *   count, so a PR cannot approve its own install script; without a base, the head's. An approval
 *   counts only for entries of its own PM's lockfiles (I2), and with a base only for names the base
 *   already had (diff: "approved by name; not in base" is NEW_SCRIPTED).
 * - Analysed on head (R37): every entry except link/workspace (the project itself); pinned and
 *   approved names always with deep semantics, on the base too. With a base (I3), so is every head
 *   registry entry not identical to a base entry, and the base entries of those names.
 * - Base (R39, when given): lockfiles detected on the base itself and pooled; none at all means an
 *   empty base (everything is new), never "no base". The base is always read, so an unreachable
 *   base ref always fails. Base packages are analysed only for names whose head entry was
 *   fingerprinted and has no registry pin: the PM-approved comparison and the NEW_SCRIPTED /
 *   PENDING / R31 decisions need base digests, pinned names never do.
 * - Local shadows (R51/R52): an entry whose `localShadow` directory has a package.json in the same tree as
 *   its lockfile (head tree for head, base tree for base), matched as macOS and Windows match names,
 *   becomes a `file` entry before anything else.
 * - Committed artifacts (R67c/R67d/R70, with a base only): read from the head commit (`headCommitted`, R71) when
 *   given, so an install run before scriptkitty or a restored cache does not count as committed.
 */
import * as path from 'node:path';
import { readApprovals } from '../approvals/index.js';
import { BinaryLockfileError, detectLockfiles } from '../lockfiles/detect.js';
import { LockfileError, NoLockfileError, type LockfileAdapter } from '../lockfiles/types.js';
import { berryCacheSlugs } from '../lockfiles/yarn-berry.js';
import type { RegistryClient } from '../registry/client.js';
import { NPM_THROWS, npmHostedGit, npmParseUrl } from '../lockfiles/npm-hosted-git.js';
import { conflictingAlgo, hasSri, sriProblem } from '../registry/integrity.js';
import { pmInstallRedirect, pmRegistryFor, pmTarballUrl, sameRegistry, underRegistry, type MachineRegistryConfig, type RegistryOf } from '../registry/effective.js';
import type { DirEntry, ReadFile } from '../util/fsread.js';
import { quoteClip } from '../util/lines.js';
import { parseJsonc } from '../util/jsonc.js';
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
  /**
   * R71: the head commit's tree (git objects), which the committed-artifact scans (Yarn Berry install folders,
   * committed node_modules) read instead of `head`, so what an install or a restored CI cache left in the working
   * tree does not count as committed. Used only when it holds every head lockfile byte for byte (it is the commit
   * checked out); otherwise, and by default, the scans read `head`.
   */
  headCommitted?: ReadFile;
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

async function loadHead(o: { head: ReadFile; headExists: Exists; lockfile?: string; client: RegistryClient; machine?: MachineRegistryConfig; base?: ReadFile }): Promise<HeadState> {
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
    // R107: under --base the base's npm config decides which registry an npm lockfile URL may name
    await resolveEffectiveRegistries(await resolveLocalShadows(await parseAll(found, o.head), o.head), found, o.head, o.client, o.machine, o.base ?? o.head),
    found,
    o.head,
    o.machine,
  );
  const approvals = await readApprovals(pmsOf(found), o.head, found.map((l) => l.path));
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
 * - an SRI `integrity`: unchanged (both sides check the same bytes, whichever registry serves them), except (R106)
 *   one without a sha512 token on an entry without a lockfile URL: `tarball` ("weak integrity"), since the package
 *   manager may merge a stronger digest from the registry its config names, and unpinnable (R107: a source pin on
 *   that integrity would bind nothing the merge respects); and (R107) an npm entry whose lockfile URL is not on the
 *   effective registry (checkNpmUrl; `trusted` is the tree whose npm config decides that, the base under --base);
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
/** npm rewrites a registry.npmjs.org lockfile URL to its configured registry (replace-registry-host, default `npmjs`). */
const NPMJS_ORIGIN = 'https://registry.npmjs.org';

const originOf = (u: string | undefined): string | undefined => {
  if (u === undefined) return undefined;
  try {
    const o = new URL(u);
    return o.protocol === 'https:' || o.protocol === 'http:' ? o.origin : undefined;
  } catch {
    return undefined;
  }
};

/** Origins (scheme, host, port) are compared as npm and scriptkitty's fetches read URLs: WHATWG, http(s) only. */
const originsOf = (...urls: (string | undefined)[]): Set<string> => new Set(urls.map(originOf).filter((o): o is string => o !== undefined));

/**
 * R107 (P-R3-1, fail closed): an npm registry entry with a lockfile URL stays `registry` only when npm fetches that
 * URL as a remote tarball, checked against the lockfile integrity, from the registry:
 * - the adapter already made a git dependency of every URL npm-package-arg reads as hosted git;
 * - reify (#registryResolved) moves a registry.npmjs.org URL (or, with replace-registry-host set, any URL) to npm's
 *   default registry from the tree under review (`npmHead`) and parses the result with npm-package-arg again: a git
 *   host there, or a registry that cannot be told, is unverifiable;
 * - the URL's origin is registry.npmjs.org, the registry npm is configured with for the name (`npmTrusted`: the
 *   base's config under --base, so a PR cannot add its own host), or the one scriptkitty fetches from (`ours`, whose
 *   config is the base's under --base, R21).
 * Anything else is an unverifiable `tarball`; the note names only the URL's origin (never credentials or a path).
 */
function checkNpmUrl(pkg: ResolvedPackage, npmHead: RegistryOf, npmTrusted: RegistryOf, ours: string): ResolvedPackage {
  const url = pkg.resolved;
  if (url === undefined) return pkg;
  const fail = (note: string): ResolvedPackage => ({ ...pkg, source: 'tarball', registryNote: pkg.registryNote === undefined ? note : `${pkg.registryNote}; ${note}` });
  const parsed = npmParseUrl(url);
  if (parsed === undefined) return fail('npm cannot read its lockfile URL');
  // npm's #registryResolved: `${registry.slice(0, -1)}${pathname}${searchParams}`, for the default registry only
  const registry = npmHead('');
  if (registry === undefined) return fail('cannot tell which registry npm rewrites its lockfile URL to');
  const moved = npmHostedGit(`${registry.slice(0, -1)}${parsed.pathname}${parsed.searchParams.toString()}`);
  if (moved === NPM_THROWS) return fail('npm rewrites its lockfile URL to its registry, which npm cannot read');
  if (moved !== undefined) return fail('npm rewrites its lockfile URL to its registry, which npm reads as a git repository');
  const at = originOf(url);
  const trusted = npmTrusted(pkg.name);
  if (at !== undefined && originsOf(NPMJS_ORIGIN, trusted, ours).has(at)) return pkg;
  const where = at === undefined ? 'its lockfile URL is not a plain http(s) URL' : `its lockfile URL is on ${quoteClip(at)}`;
  return fail(
    trusted === undefined
      ? `${where}; cannot tell which registry npm is configured with`
      : `${where}, not on the registry npm is configured with (${quoteClip(trusted)})`,
  );
}

/** R106: the note on a registry entry whose SRI has no sha512 token and whose URL comes from config. */
const WEAK_INTEGRITY = 'weak integrity: the package manager may accept a stronger digest from the registry';
/**
 * R107 (I-R3-1): why such an entry cannot be pinned: a source pin would bind the very integrity the registry's merge
 * defeats, so a later .npmrc-only change would pass.
 */
const WEAK_UNPINNABLE =
  'its integrity has no sha512 digest and no tarball URL in the lockfile, so no pin holds it; use a version with a sha512 integrity, or a lockfile that records the tarball URL (npm: `resolved`)';
const hasSha512 = (sri: string): boolean => sri.split(/[ \t\n\r\f\v]+/).some((t) => t.startsWith('sha512-'));

/** R59: package managers whose registry entries scriptkitty trusts only with an SRI integrity. */
const SRI_ONLY: ReadonlySet<PmId> = new Set(['npm', 'pnpm', 'yarn-classic']);

export async function resolveEffectiveRegistries(
  pkgs: ResolvedPackage[],
  lockfiles: { path: string; adapter: LockfileAdapter }[],
  read: ReadFile,
  client: RegistryClient,
  machine: MachineRegistryConfig | undefined,
  trusted: ReadFile = read,
): Promise<ResolvedPackage[]> {
  const pmOf = new Map(lockfiles.map((l) => [l.path, l.adapter.pm] as const));
  let trustedNpm: Promise<RegistryOf> | undefined;
  const npmTrusted = (): Promise<RegistryOf> => (trustedNpm ??= trusted === read ? lookup('npm') : pmRegistryFor('npm', trusted, machine));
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
      // C1 (R104): two distinct digests for one algorithm pin nothing (the package manager accepts either), whatever
      // the package manager: such an entry is no SRI entry anywhere, so it is an unverifiable tarball
      const conflict = conflictingAlgo(pkg.integrity);
      if (conflict !== undefined) {
        return {
          ...pkg,
          source: 'tarball',
          registryNote: `its integrity carries more than one ${conflict} digest: the package manager accepts any of them, so it pins no bytes`,
        } satisfies ResolvedPackage;
      }
      // R105: so does any other non-empty integrity that is not strictly SRI: ssri checks algorithms, options and
      // cases scriptkitty does not, so the package manager may accept other bytes than scriptkitty verifies
      if (pkg.integrity !== undefined && pkg.integrity.trim() !== '' && !hasSri(pkg.integrity)) {
        return {
          ...pkg,
          source: 'tarball',
          registryNote: `its integrity has ${sriProblem(pkg.integrity) ?? 'no SRI'}: the package manager may check a digest scriptkitty does not, so it pins no bytes`,
        } satisfies ResolvedPackage;
      }
      // R106: a weak SRI pins bytes only where the lockfile fixes the URL. Without one (npm without `resolved`;
      // pnpm, Yarn 1, Bun and Deno registry entries fetched through registry config) the package manager may take a
      // stronger digest from the registry it is configured with: npm's pacote merges the packument's
      // `dist.integrity` into a lockfile SRI that shares no algorithm with it, and ssri checks the strongest. Only a
      // sha512 token (the strongest ssri parses and Node hashes) makes such a merge an EINTEGRITY instead.
      if (pm !== undefined && hasSri(pkg.integrity) && pkg.resolved === undefined && !hasSha512(pkg.integrity!)) {
        return { ...pkg, source: 'tarball', registryNote: WEAK_INTEGRITY, unpinnable: WEAK_UNPINNABLE } satisfies ResolvedPackage;
      }
      // R59: an SRI integrity pins the bytes for both the package manager and scriptkitty
      if (pm === 'npm' && hasSri(pkg.integrity)) return checkNpmUrl(pkg, await lookup(pm), await npmTrusted(), client.registryFor(pkg.name));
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

/** R67c: bounds on the committed-artifact comparison; anything over them counts as changed. */
export const BERRY_COMPARE_LIMITS = { filesPerDir: 2000, files: 20_000, bytes: 1024 * 1024 * 1024 };

type Compared = 'same' | 'differs' | { cannot: string };

/** Byte comparison of head and base files at the same path, within BERRY_COMPARE_LIMITS (shared across calls). */
function berryComparer(head: ReadFile, base: ReadFile) {
  const used = { files: 0, bytes: 0 };
  const hash = async (r: ReadFile, rel: string): Promise<{ sha256: string; size: number } | undefined | { cannot: string }> => {
    try {
      return await r.digest!(rel);
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      return { cannot: e.message };
    }
  };
  const file = async (rel: string): Promise<Compared> => {
    if (head.digest === undefined || base.digest === undefined) return { cannot: 'a tree cannot hash files' };
    if (++used.files > BERRY_COMPARE_LIMITS.files) return { cannot: 'too many files to compare' };
    const h = await hash(head, rel);
    const b = await hash(base, rel);
    if (h !== undefined && 'cannot' in h) return h;
    if (b !== undefined && 'cannot' in b) return b;
    if (h === undefined || b === undefined) return h === b ? 'same' : 'differs';
    used.bytes += h.size + b.size;
    if (used.bytes > BERRY_COMPARE_LIMITS.bytes) return { cannot: 'too many bytes to compare' };
    return h.sha256 === b.sha256 && h.size === b.size ? 'same' : 'differs';
  };
  /** Every file under `dir` (relative paths), or why not; 'other' entries cannot be compared. */
  const walk = async (r: ReadFile, dir: string): Promise<string[] | { cannot: string }> => {
    const out: string[] = [];
    const stack = [''];
    while (stack.length > 0) {
      const sub = stack.pop()!;
      const ents = await listNames(r, sub === '' ? dir : `${dir}/${sub}`);
      if (ents === 'unknown') return { cannot: 'cannot list it' };
      for (const e of ents) {
        const rel = sub === '' ? e.name : `${sub}/${e.name}`;
        if (e.kind === 'other') return { cannot: `${quoteClip(rel)} is not a regular file` };
        if (e.kind === 'dir') stack.push(rel);
        else out.push(rel);
        if (out.length + stack.length > BERRY_COMPARE_LIMITS.filesPerDir) return { cannot: 'too many files to compare' };
      }
    }
    return out.sort();
  };
  const dir = async (rel: string): Promise<Compared> => {
    const h = await walk(head, rel);
    if (!Array.isArray(h)) return h;
    const b = await walk(base, rel);
    if (!Array.isArray(b)) return b;
    if (h.length !== b.length || h.some((x, i) => x !== b[i])) return 'differs';
    for (const f of h) {
      const c = await file(`${rel}/${f}`);
      if (c !== 'same') return c;
    }
    return 'same';
  };
  /** R70: two symlinks at the same path, by target. */
  const link = async (rel: string): Promise<Compared> => {
    if (head.linkTarget === undefined || base.linkTarget === undefined) return { cannot: 'a tree cannot read links' };
    if (++used.files > BERRY_COMPARE_LIMITS.files) return { cannot: 'too many files to compare' };
    try {
      return (await head.linkTarget(rel)) === (await base.linkTarget(rel)) ? 'same' : 'differs';
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      return { cannot: e.message };
    }
  };
  /** R70: one more directory entry walked; false once over BERRY_COMPARE_LIMITS.files. */
  const tick = (): boolean => ++used.files <= BERRY_COMPARE_LIMITS.files;
  return { file, dir, link, tick };
}

/** A committed zip's slug: its name without `-<cacheKey or checksum prefix>.zip` (Cache.getVersionFilename/getChecksumFilename). */
const ZIP_NAME = /^(.+)-[A-Za-z0-9]+\.zip$/;
/** An unplugged virtual instance (`<ident>-virtual-<hash>`): its hash depends on the dependency tree, not the lockfile. */
const VIRTUAL_SLUG = /^(.+)-virtual-[0-9a-f]{10}$/;

/**
 * R67d: the entries a Yarn slug (a zip stem, an unplugged or store directory) belongs to: by each entry's
 * berryCacheSlugs; a virtual instance `<ident>-virtual-<hash>` belongs to every entry of that ident.
 */
function berrySlugOwners(pkgs: ResolvedPackage[]): (slug: string | undefined) => ResolvedPackage[] {
  const bySlug = new Map<string, ResolvedPackage[]>();
  const byIdent = new Map<string, ResolvedPackage[]>();
  const push = (m: Map<string, ResolvedPackage[]>, k: string, p: ResolvedPackage): void => {
    const l = m.get(k);
    if (l === undefined) m.set(k, [p]);
    else if (!l.includes(p)) l.push(p);
  };
  for (const p of pkgs) {
    for (const s of p.berryLocator === undefined ? [] : berryCacheSlugs(p.berryLocator)) push(bySlug, s, p);
    push(byIdent, p.name.replace('/', '-'), p);
  }
  return (slug) => {
    if (slug === undefined) return [];
    const exact = bySlug.get(slug);
    if (exact !== undefined) return exact;
    const v = VIRTUAL_SLUG.exec(slug);
    return (v !== null ? byIdent.get(v[1]!) : undefined) ?? [];
  };
}

/**
 * R67/R67b/R67c/R67d (Yarn Berry, runCheck with a base only; base-less runs classify by the lockfile alone, so
 * approve and init pins match). Yarn installs an entry of any kind from a committed cache zip (checked against the
 * lockfile checksum only, not even that under a non-default checksumBehavior) and runs an unplugged package from
 * the files in pnpUnpluggedFolder: neither is what the lockfile names. Only what the PR changes counts (R67c), so
 * approvals stick. Every file in every folder Yarn installs from (berryConfig: its cache folder, its mirror
 * `<globalFolder>/cache`, pnpUnpluggedFolder) is compared with the base's file at the same path, when the base used
 * that folder too (otherwise each file counts as new). An added, changed or removed file belongs to the entries
 * whose Yarn slug names it (berryCacheSlugs: a patch also owns the zips of its sources; a virtual unplugged
 * directory belongs to every entry of its ident). Each such entry becomes UNVERIFIABLE and unpinnable (its pin
 * binds a checksum Yarn may not check against those bytes; a registry entry becomes a `tarball`). An added or
 * changed file that belongs to no entry makes every Berry entry UNVERIFIABLE; a removed one is ignored (Yarn reads
 * it for no entry). checksumBehavior set to anything but `throw` and differing from the base's flags every entry
 * with a committed zip. A .yarnrc.yml or folder that cannot be told, or a folder that cannot be listed, flags
 * every Berry entry. A comparison that cannot be made (no file hashing, an unreadable or non-regular file, over
 * BERRY_COMPARE_LIMITS) counts as a change.
 */
async function applyBerryCache(
  pkgs: ResolvedPackage[],
  lockfiles: { path: string; adapter: LockfileAdapter }[],
  read: ReadFile,
  baseRead: ReadFile,
): Promise<ResolvedPackage[]> {
  const berry = new Set(lockfiles.filter((l) => l.adapter.pm === 'yarn-berry').map((l) => l.path));
  if (berry.size === 0) return pkgs;
  const subject = (p: ResolvedPackage): boolean => berry.has(p.lockfile) && p.source !== 'workspace' && p.source !== 'link';
  const ownersOf = berrySlugOwners(pkgs.filter(subject));

  const cfg = await berryConfig(read);
  const baseCfg = await berryConfig(baseRead);
  const cmp = berryComparer(read, baseRead);
  const notes = new Map<ResolvedPackage, string>();
  const zipped = new Set<ResolvedPackage>();
  let all: string | undefined;
  const flag = (owners: ResolvedPackage[], why: string, unowned: string | undefined): void => {
    if (owners.length === 0 && unowned !== undefined) all ??= unowned;
    for (const p of owners) if (!notes.has(p)) notes.set(p, why);
  };
  /** Every top-level entry of one install folder, head against base; removals from the base too. */
  const committed: string[] = [];
  const scan = async (folder: string, kind: 'cache' | 'unplugged', baseUsed: boolean): Promise<void> => {
    const sub = await submoduleChange(read, baseRead, folder);
    if (sub === 'same') return;
    if (sub !== undefined) {
      all ??= sub;
      return;
    }
    const head = await listNames(read, folder);
    if (head === 'unknown') {
      all ??= `cannot tell what Yarn installs from ${quoteClip(folder)} (it cannot be listed)`;
      return;
    }
    if (head.length > 0) committed.push(folder);
    const at = (name: string): string => (folder === '' ? name : `${folder}/${name}`);
    const slugOf = (name: string, kindOf: DirEntry['kind']): string | undefined =>
      kind === 'unplugged' ? (kindOf === 'dir' ? name : undefined) : kindOf === 'file' ? ZIP_NAME.exec(name)?.[1] : undefined;
    const what = (p: string): string =>
      kind === 'unplugged' ? `Yarn's unplugged copy ${quoteClip(p)}` : ZIP_NAME.test(p) ? `committed Yarn cache zip ${quoteClip(p)}` : `committed file ${quoteClip(p)} in a Yarn cache folder`;
    for (const e of head) {
      const p = at(e.name);
      const owners = ownersOf(slugOf(e.name, e.kind));
      if (kind === 'cache') for (const o of owners) zipped.add(o);
      const c: Compared = e.kind === 'other' ? { cannot: 'not a regular file or directory' } : !baseUsed ? 'differs' : e.kind === 'dir' ? await cmp.dir(p) : await cmp.file(p);
      if (c === 'same') continue;
      const why = c === 'differs' ? `${what(p)} differs from the base (new or changed bytes)` : `cannot compare ${what(p)} with the base (${c.cannot})`;
      flag(owners, `${why}: Yarn installs it as committed`, `${why}, and it belongs to no package scriptkitty can name`);
    }
    if (!baseUsed) return;
    const base = await listNames(baseRead, folder);
    const names = new Set(head.map((e) => e.name));
    // a removed file matters only to an entry that still names it (Yarn then fetches it elsewhere)
    for (const e of base === 'unknown' ? [] : base) {
      if (!names.has(e.name)) flag(ownersOf(slugOf(e.name, e.kind)), `${what(at(e.name))} was removed in the PR: Yarn installs it from elsewhere`, undefined);
    }
  };

  if (typeof cfg === 'string') all = cfg;
  else {
    const baseOk = typeof baseCfg === 'string' ? undefined : baseCfg;
    for (const f of cfg.caches) await scan(f, 'cache', baseOk?.caches.includes(f) === true);
    await scan(cfg.unplugged, 'unplugged', baseOk?.unplugged === cfg.unplugged);
    if (committed.length > 0) all ??= await attributesChange(cmp, committed);
    const cbChanged = cfg.checksumBehavior !== undefined && baseOk?.checksumBehavior !== cfg.checksumBehavior;
    if (cbChanged) {
      for (const p of zipped) {
        if (!notes.has(p)) notes.set(p, `the PR sets checksumBehavior ${quoteClip(cfg.checksumBehavior!)} and a committed Yarn cache zip for it is in the tree: Yarn may install that zip unchecked`);
      }
    }
  }
  return pkgs.map((pkg) => {
    if (!subject(pkg)) return pkg;
    const note = all !== undefined ? `${all}: Yarn may install any Berry entry from committed files` : notes.get(pkg);
    if (note === undefined) return pkg;
    const out: ResolvedPackage = { ...pkg, unpinnable: note, registryNote: pkg.registryNote === undefined ? note : `${pkg.registryNote}; ${note}` };
    if (pkg.source === 'registry') {
      out.source = 'tarball';
      out.resolved = pkg.resolved ?? pkg.berryLocator ?? `${pkg.name}@npm:${pkg.version}`;
    }
    return out;
  });
}

/**
 * R78b: a scanned install folder that is itself a submodule (gitlink), or lies in one, is not in the tree git
 * lists, but a clone with its submodules checks it out. The folder and each folder above it are looked up, head
 * and base: the first gitlink found is the commit both must record. 'same' when they do (nothing committed in
 * the tree changed there), a note when they differ or only one side has it, undefined when neither has one.
 */
async function submoduleChange(read: ReadFile, baseRead: ReadFile, folder: string): Promise<string | 'same' | undefined> {
  const parts = folder.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const d = parts.slice(0, i).join('/');
    const h = await read.gitlink?.(d);
    const b = await baseRead.gitlink?.(d);
    if (h === undefined && b === undefined) continue;
    if (h === b) return 'same';
    const how = b === undefined ? 'added in the PR' : h === undefined ? 'removed in the PR' : 'moved to another commit';
    return `${quoteClip(d)} is a git submodule ${how}: a checkout with its submodules installs what that commit holds`;
  }
  return undefined;
}

/**
 * R78: git applies a .gitattributes in a folder or any folder above it when it checks out committed files (eol,
 * filters, working-tree-encoding), so one that differs from the base can change the bytes of an unchanged
 * committed install folder. The first such file at the root or above any of `roots` (head against base), as a
 * note, or undefined.
 */
async function attributesChange(cmp: ReturnType<typeof berryComparer>, roots: string[]): Promise<string | undefined> {
  const dirs = new Set<string>(['']);
  for (const r of roots) {
    const parts = r.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  for (const d of [...dirs].sort()) {
    const f = d === '' ? '.gitattributes' : `${d}/.gitattributes`;
    const c = await cmp.file(f);
    if (c === 'same') continue;
    return c === 'differs'
      ? `${quoteClip(f)} differs from the base: git may check out the committed install files with other bytes`
      : `cannot compare ${quoteClip(f)} with the base (${c.cannot})`;
  }
  return undefined;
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
  /**
   * R67d: the folders in the tree Yarn takes cache zips from, relative to the root: its cache folder (Cache.cwd)
   * and its mirror `<globalFolder>/cache` (Cache.mirrorCwd, copied from on a cache miss).
   */
  caches: string[];
  /** checksumBehavior when set to anything but the default `throw`. */
  checksumBehavior?: string;
  unplugged: string;
  /** R70: pnpmStoreFolder (the nodeLinker pnpm store, `<slug>/package`) when set to a folder outside node_modules. */
  store?: string;
}

/**
 * R67b/R67d: the folders the head .yarnrc.yml makes Yarn install from, and its checksumBehavior. A string is why
 * they cannot be told (every Berry entry is then UNVERIFIABLE). Yarn 4.19.0: enableGlobalCache (default true)
 * sets cacheFolder to `<globalFolder>/cache`; otherwise cacheFolder (default `.yarn/cache`) is the cache and, with
 * enableMirror (default true), `<globalFolder>/cache` its mirror. globalFolder defaults outside the repository.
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
  const bool = (key: string): boolean | undefined | false | 'bad' => {
    const v = rc[key];
    return v === undefined ? undefined : v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : 'bad';
  };
  const bad = (key: string): string => `cannot tell where Yarn caches packages (.yarnrc.yml ${key} is ${quoteClip(String(rc[key]))})`;
  const globalCache = bool('enableGlobalCache') ?? true;
  if (globalCache === 'bad') return bad('enableGlobalCache');
  const mirror = bool('enableMirror') ?? true;
  if (mirror === 'bad') return bad('enableMirror');
  const caches = new Set<string>();
  const gf = globalCache || mirror ? folder('globalFolder', undefined) : undefined;
  if (gf === false) return bad('globalFolder');
  const globalCacheDir = gf === undefined ? undefined : gf === '' ? 'cache' : `${gf}/cache`;
  if (globalCache) {
    if (globalCacheDir !== undefined) caches.add(globalCacheDir);
  } else {
    const cf = folder('cacheFolder', '.yarn/cache');
    if (cf === false || cf === undefined) return bad('cacheFolder');
    caches.add(cf);
    if (mirror && globalCacheDir !== undefined) caches.add(globalCacheDir);
  }
  const u = folder('pnpUnpluggedFolder', '.yarn/unplugged');
  if (u === false) return bad('pnpUnpluggedFolder');
  const out: BerryConfig = { caches: [...caches], unplugged: u ?? '.yarn/unplugged' };
  const st = folder('pnpmStoreFolder', undefined);
  if (st === false) return bad('pnpmStoreFolder');
  if (st !== undefined && st !== 'node_modules' && !st.startsWith('node_modules/')) out.store = st;
  const cb = rc['checksumBehavior'];
  if (cb !== undefined && cb !== 'throw') out.checksumBehavior = typeof cb === 'string' ? cb : '(not a string)';
  return out;
}

/** R67d: the folders in the tree Yarn installs from under the tree's .yarnrc.yml, or why they cannot be told. */
export async function berryInstallFolders(read: ReadFile): Promise<{ caches: string[]; unplugged: string } | string> {
  const c = await berryConfig(read);
  return typeof c === 'string' ? c : { caches: c.caches, unplugged: c.unplugged };
}

/** R70: bound on the directories visited to find workspace folders; over it, every entry counts. */
const WORKSPACE_DIRS_LIMIT = 10_000;

/** A repo-relative join that never leaves the tree; undefined for an absolute or `..` path. */
function joinRel(dir: string, rel: string): string | undefined {
  if (rel.startsWith('/') || rel.includes('\\') || /^[A-Za-z]:/.test(rel)) return undefined;
  const parts = [...dir.split('/'), ...rel.split('/')].filter((x) => x !== '' && x !== '.');
  return parts.includes('..') ? undefined : parts.join('/');
}

/**
 * R70: the folders whose node_modules a package manager reuses: each lockfile's folder and its workspaces
 * (lockfile `workspace:` entries; package.json `workspaces`, pnpm-workspace.yaml `packages`, deno.json `workspace`,
 * with every glob segment read as any folder, a superset), or why they cannot be told.
 */
async function packageDirs(read: ReadFile, lockfiles: { path: string }[], pkgs: ResolvedPackage[]): Promise<string[] | string> {
  const out = new Set<string>();
  let visited = 0;
  const dirsUnder = async (dir: string, deep: boolean): Promise<string[] | string> => {
    const found: string[] = [];
    const stack = [dir];
    while (stack.length > 0) {
      const d = stack.pop()!;
      const ents = await listNames(read, d);
      if (ents === 'unknown') return `${quoteClip(d)} cannot be listed`;
      for (const e of ents) {
        // R78b: a submodule is a folder in a checkout with its submodules
        if ((e.kind !== 'dir' && e.gitlink === undefined) || e.name === 'node_modules' || e.name.startsWith('.')) continue;
        if (++visited > WORKSPACE_DIRS_LIMIT) return 'too many folders to look for workspaces in';
        const sub = d === '' ? e.name : `${d}/${e.name}`;
        found.push(sub);
        if (deep) stack.push(sub);
      }
    }
    return found;
  };
  const expand = async (root: string, pattern: string): Promise<string | undefined> => {
    if (pattern.startsWith('!')) return undefined;
    if (joinRel('', pattern) === undefined) return undefined; // outside the tree: nothing committed here
    let cur = [root];
    for (const seg of pattern.split('/').filter((x) => x !== '' && x !== '.')) {
      const next: string[] = [];
      for (const c of cur) {
        if (seg === '**') {
          const all = await dirsUnder(c, true);
          if (typeof all === 'string') return all;
          next.push(c, ...all);
        } else if (/[*?[\]{}()!+@]/.test(seg)) {
          const all = await dirsUnder(c, false);
          if (typeof all === 'string') return all;
          next.push(...all);
        } else next.push(c === '' ? seg : `${c}/${seg}`);
      }
      cur = next;
    }
    for (const c of cur) out.add(c);
    return undefined;
  };
  const roots = new Set(lockfiles.map((l) => joinRel(path.posix.dirname(l.path), '') ?? ''));
  for (const r of roots) out.add(r);
  for (const p of pkgs) {
    if (p.source !== 'workspace' || p.resolved?.startsWith('workspace:') !== true) continue;
    const d = joinRel(joinRel(path.posix.dirname(p.lockfile), '') ?? '', p.resolved.slice('workspace:'.length));
    if (d !== undefined) out.add(d);
  }
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  for (const r of roots) {
    const patterns: string[] = [];
    const at = (f: string): string => (r === '' ? f : `${r}/${f}`);
    const tryParse = async (f: string, parse: (t: string) => unknown): Promise<unknown> => {
      const t = await read(at(f));
      if (t === undefined) return undefined;
      try {
        return parse(t);
      } catch {
        return undefined; // the package manager refuses it too
      }
    };
    const pj = await tryParse('package.json', (t) => JSON.parse(t));
    if (isObj(pj)) patterns.push(...strings(pj['workspaces']), ...(isObj(pj['workspaces']) ? strings(pj['workspaces']['packages']) : []));
    const ws = await tryParse('pnpm-workspace.yaml', (t) => parseStrictYaml(t));
    if (isObj(ws)) patterns.push(...strings(ws['packages']));
    for (const f of ['deno.json', 'deno.jsonc']) {
      const d = await tryParse(f, parseJsonc);
      if (isObj(d)) patterns.push(...strings(d['workspace']), ...(isObj(d['workspace']) ? strings(d['workspace']['members']) : []));
    }
    for (const pat of patterns) {
      const why = await expand(r, pat);
      if (why !== undefined) return why;
    }
  }
  return [...out].filter((d) => !d.split('/').includes('node_modules'));
}

type Change = { path: string; why: Compared };

/**
 * R78: two 'other' entries at one path. Submodules (gitlinks) compare by the commit they record (drift-only, like
 * any file); two symbolic links by target (undefined: the caller reads them); anything else (a FIFO, a socket, a
 * gitlink against a symlink) cannot be compared, so it counts as a change.
 */
function special(h: DirEntry, b: DirEntry): Compared | undefined {
  if (h.gitlink !== undefined || b.gitlink !== undefined) return h.gitlink !== undefined && h.gitlink === b.gitlink ? 'same' : 'differs';
  if (h.symlink === true && b.symlink === true) return undefined;
  return { cannot: 'not a regular file, directory, symbolic link or submodule' };
}

/**
 * R70: every path under `root` whose file, symlink target or presence differs between head and base (a folder
 * only on one side counts by each file in it), within BERRY_COMPARE_LIMITS; a string when the walk is over them
 * or a folder cannot be listed.
 */
async function treeChanges(cmp: ReturnType<typeof berryComparer>, head: ReadFile, base: ReadFile, root: string): Promise<Change[] | string> {
  const out: Change[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const d = stack.pop()!;
    const h = await listNames(head, d);
    const b = await listNames(base, d);
    if (h === 'unknown' || b === 'unknown') return `cannot list ${quoteClip(d)}`;
    const pairs = new Map<string, [DirEntry | undefined, DirEntry | undefined]>();
    for (const e of h) pairs.set(e.name, [e, undefined]);
    for (const e of b) pairs.set(e.name, [pairs.get(e.name)?.[0], e]);
    for (const [name, [he, be]] of pairs) {
      if (!cmp.tick()) return 'too many files to compare';
      const p = `${d}/${name}`;
      const hk = he?.kind;
      const bk = be?.kind;
      if (hk === 'dir' || bk === 'dir') {
        stack.push(p);
        if ((hk ?? 'dir') !== 'dir' || (bk ?? 'dir') !== 'dir') out.push({ path: p, why: 'differs' });
        continue;
      }
      const why: Compared = hk !== bk ? 'differs' : hk === 'file' ? await cmp.file(p) : special(he!, be!) ?? (await cmp.link(p));
      if (why !== 'same') out.push({ path: p, why });
    }
  }
  return out;
}

/**
 * R70: the package a changed path under a committed node_modules (or a Yarn pnpm store) belongs to: the name after
 * the deepest `node_modules/` (`@scope/name` for a scope); under `.pnpm/`, `.bun/` or `.deno/`, the name of the
 * `<name>@<version>` folder (`+` for the scope's `/`); under `.store/`, the Yarn slug of the folder. Undefined for
 * state files and anything else no package owns (`.yarn-state.yml`, `.modules.yaml`, `.bin`, `.package-lock.json`...).
 */
function nodeModulesOwner(p: string): { name: string } | { slug: string } | undefined {
  const segs = p.split('/');
  const i = segs.lastIndexOf('node_modules');
  const a = segs[i + 1];
  const b = segs[i + 2];
  if (i < 0 || a === undefined) return undefined;
  if (a.startsWith('@')) return b === undefined ? undefined : { name: `${a}/${b}` };
  if (!a.startsWith('.')) return { name: a };
  if (b === undefined) return undefined;
  if (a === '.pnpm' || a === '.bun' || a === '.deno') {
    const at = b.indexOf('@', 1);
    return at < 0 ? undefined : { name: b.slice(0, at).replace('+', '/') };
  }
  return a === '.store' ? { slug: b } : undefined;
}

/**
 * R70 (PM-generic; runCheck with a base only, like R67b): every package manager except npm (npm ci deletes it)
 * reuses a committed node_modules as it is, so a PR that changes one changes what is installed. Each package
 * folder's node_modules (packageDirs) that the head has is compared with the base's, drift-only (R67c): an added,
 * changed or removed file or symlink flags the entries of the non-npm package managers that it belongs to
 * (nodeModulesOwner), as UNVERIFIABLE and unpinnable; one that belongs to no entry flags them all. A Yarn
 * pnpmStoreFolder set outside node_modules is compared the same way (`<slug>/package`). Bounded by
 * BERRY_COMPARE_LIMITS; over them, or when a folder cannot be listed, every such entry is flagged.
 */
async function applyCommittedNodeModules(
  pkgs: ResolvedPackage[],
  lockfiles: { path: string; adapter: LockfileAdapter }[],
  read: ReadFile,
  baseRead: ReadFile,
): Promise<ResolvedPackage[]> {
  const pmLocks = lockfiles.filter((l) => l.adapter.pm !== 'npm');
  if (pmLocks.length === 0) return pkgs;
  const covered = new Set(pmLocks.map((l) => l.path));
  const mine = pkgs.filter((p) => covered.has(p.lockfile));
  const byName = new Map<string, ResolvedPackage[]>();
  for (const p of mine) byName.set(p.name, [...(byName.get(p.name) ?? []), p]);
  const berry = new Set(pmLocks.filter((l) => l.adapter.pm === 'yarn-berry').map((l) => l.path));
  const bySlug = berrySlugOwners(mine.filter((p) => berry.has(p.lockfile)));
  const cmp = berryComparer(read, baseRead);
  const notes = new Map<ResolvedPackage, string>();
  let all: string | undefined;
  const flag = (owners: ResolvedPackage[], what: string): void => {
    if (owners.length === 0) all ??= `${what}, and it belongs to no package scriptkitty can name`;
    for (const o of owners) if (!notes.has(o)) notes.set(o, `${what}: the package manager reuses the committed node_modules as it is`);
  };
  const describe = (c: Change): string =>
    c.why === 'differs'
      ? `committed ${quoteClip(c.path)} differs from the base (new, changed or removed)`
      : c.why === 'same'
        ? ''
        : `cannot compare the committed ${quoteClip(c.path)} with the base (${c.why.cannot})`;
  const trees: { root: string; owner: (rel: string) => ReturnType<typeof nodeModulesOwner> }[] = [];
  const dirs = await packageDirs(read, pmLocks, mine);
  if (typeof dirs === 'string') all = `cannot tell which committed node_modules the package manager reuses (${dirs})`;
  else for (const d of dirs) trees.push({ root: d === '' ? 'node_modules' : `${d}/node_modules`, owner: nodeModulesOwner });
  if (berry.size > 0) {
    const cfg = await berryConfig(read);
    if (typeof cfg !== 'string' && cfg.store !== undefined) {
      const store = cfg.store;
      trees.push({ root: store, owner: (p) => ({ slug: p.slice(store.length + 1).split('/')[0]! }) });
    }
  }
  for (const t of trees) {
    if (all !== undefined) break;
    const sub = await submoduleChange(read, baseRead, t.root);
    if (sub === 'same') continue;
    if (sub !== undefined) {
      all = sub;
      break;
    }
    const here = await listNames(read, t.root);
    if (here === 'unknown') all = `cannot tell what is committed in ${quoteClip(t.root)} (it cannot be listed)`;
    if (here === 'unknown' || here.length === 0) continue; // none in the head: the package manager installs afresh
    all ??= await attributesChange(cmp, [t.root]);
    if (all !== undefined) break;
    const changes = await treeChanges(cmp, read, baseRead, t.root);
    if (typeof changes === 'string') {
      all = `cannot compare the committed ${quoteClip(t.root)} with the base (${changes})`;
      break;
    }
    for (const c of changes) {
      const o = t.owner(c.path);
      const owners = o === undefined ? [] : 'name' in o ? (byName.get(o.name) ?? []) : bySlug(o.slug);
      flag(owners, describe(c));
    }
  }
  return pkgs.map((pkg) => {
    if (!covered.has(pkg.lockfile) || pkg.source === 'workspace' || pkg.source === 'link' || pkg.unpinnable !== undefined) return pkg;
    const note = all !== undefined ? `${all}: the package manager may install any entry from the committed node_modules` : notes.get(pkg);
    if (note === undefined) return pkg;
    const out: ResolvedPackage = { ...pkg, unpinnable: note, registryNote: pkg.registryNote === undefined ? note : `${pkg.registryNote}; ${note}` };
    if (pkg.source === 'registry') {
      out.source = 'tarball';
      out.resolved = pkg.resolved ?? pkg.berryLocator ?? `${pkg.name}@${pkg.version}`;
    }
    return out;
  });
}

const pmsOf = (ls: { adapter: LockfileAdapter }[]): PmId[] => [...new Set(ls.map((l) => l.adapter.pm))];

const baseLockfileError = (e: unknown): unknown => (e instanceof LockfileError ? new LockfileError(`base ref: ${e.message}`) : e);

/**
 * R39: base lockfiles are detected on the base itself (each parsed by its own adapter, all packages
 * pooled; diff matches by name), so a lockfile or PM switch does not empty the base. No lockfile at
 * all → empty base; a binary-only bun.lockb is skipped (its PM contributes nothing). With `lockfile`, the base's lockfile at that path is used when it has one.
 */
async function loadBase(o: CheckOptions, base: ReadFile, h: HeadState): Promise<{ pkgs: ResolvedPackage[]; approvals: PmApproval[] }> {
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
  try {
    return { pkgs, approvals: await readApprovals(pmsOf(h.lockfiles), base, h.lockfiles.map((l) => l.path)) };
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

/**
 * I3: what makes a head entry "the same as the base's": name, version, integrity, resolved URL, and (more
 * conservative than R104 asks) the lockfile's script hint, since a PR that only flips it changes what is trusted.
 */
const entryIdentity = (p: ResolvedPackage): string =>
  JSON.stringify([p.name, p.version, p.integrity ?? null, p.resolved ?? null, p.hasInstallScript]);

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

/** R71: the tree the committed-artifact scans read: the head commit when it holds the head lockfiles as read. */
async function committedTree(o: CheckOptions, h: HeadState): Promise<ReadFile> {
  const c = o.headCommitted;
  if (c === undefined) return o.head;
  for (const l of h.lockfiles) {
    let same: boolean;
    try {
      same = (await c(l.path)) === (await o.head(l.path));
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      same = false;
    }
    if (!same) return o.head;
  }
  return c;
}

const uniqueIds = (pkgs: ResolvedPackage[]): number => new Set(pkgs.map((p) => `${p.name}@${p.version}`)).size;

export async function runCheck(o: CheckOptions): Promise<Report> {
  const h = await loadHead(o);
  let approvals = h.approvals;
  let basePkgs: ResolvedPackage[] | undefined;
  if (o.base !== undefined) {
    const b = await loadBase(o, o.base, h);
    basePkgs = b.pkgs;
    // R36: a PR cannot approve its own install scripts; only approvals the base already had count.
    approvals = h.approvals.filter((a) => b.approvals.some((x) => x.name === a.name && x.pm === a.pm));
  }
  // R67b: Berry's committed-artifact rules need a base; without one the lockfile alone decides (as for approve
  // and init, so their pins match)
  if (o.base !== undefined) {
    const committed = await committedTree(o, h);
    h.pkgs = await applyBerryCache(h.pkgs, h.lockfiles, committed, o.base);
    // R70: so do committed node_modules trees, for every package manager but npm
    h.pkgs = await applyCommittedNodeModules(h.pkgs, h.lockfiles, committed, o.base);
  }
  const approvedFor = approvedDeep(o.deep === true, h.pins, approvals);
  let headDeep = approvedFor;
  let baseDeep = approvedFor;
  if (basePkgs !== undefined) {
    // I3 (R104): the lockfile's script hint (npm `hasInstallScript`) and the registry manifest are the PR's to
    // edit, and npm runs node-gyp for an on-disk binding.gyp whatever they say. So every head registry entry that
    // is not identical to a base entry is analysed with deep semantics (its tarball is always read); the cost
    // follows the PR's lockfile diff. Base entries of those names are analysed deep too, so the comparison is like
    // with like.
    const inBase = new Set(basePkgs.map(entryIdentity));
    const changed = (p: ResolvedPackage): boolean => p.source === 'registry' && !inBase.has(entryIdentity(p));
    const changedNames = new Set(h.pkgs.filter(changed).map((p) => p.name));
    headDeep = (p) => approvedFor(p) || changed(p);
    baseDeep = (p) => approvedFor(p) || changedNames.has(p.name);
  }
  const analyzed = await analyzeHead(h.pkgs, o.client, headDeep);
  const base = basePkgs === undefined ? undefined : await analyzeBase(basePkgs, analyzed, h.pins, o.client, baseDeep);
  const lockfilePms = Object.fromEntries(h.lockfiles.map((l) => [l.path, l.adapter.pm] as const));
  const findings = diff({ head: analyzed, ...(base !== undefined ? { base } : {}), pins: h.pins, pmApprovals: approvals, lockfilePms });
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
  // I2: an approval counts for an entry only from the PM of the entry's own lockfile
  const pmOf = new Map(h.lockfiles.map((l) => [l.path, l.adapter.pm] as const));
  const approved = new Set(h.approvals.map((a) => JSON.stringify([a.pm, a.name])));
  const isApproved = (p: ResolvedPackage): boolean => {
    const pm = pmOf.get(p.lockfile);
    return pm !== undefined && approved.has(JSON.stringify([pm, p.name]));
  };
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
    if (pinnable && isApproved(pkg)) {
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
