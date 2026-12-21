import { createHash } from 'node:crypto';
import type { ResolvedPackage, Source } from '../core/model.js';
import { quoteClip, yamlTopKeyLines } from '../util/lines.js';
import { isObj, parseStrictYaml, StrictYamlError } from '../util/yamlstrict.js';
import { LockfileError, type LockfileAdapter } from './types.js';

// spec (verified 2026-12-21 against the source of Yarn 4.19.0, the @yarnpkg/cli-dist bundle; fixture
// test/fixtures/yarn-berry/real/yarn.lock is real `yarn install --mode=update-lockfile` output, the adapter
// fixture adds hand-written entries for the shapes that need GitHub or a conventional registry):
// - Project.setupResolutions reads yarn.lock with parseSyml: a file whose leading comments include a
//   `# yarn lockfile v1` line goes to Yarn's legacy PEG parser, anything else to js-yaml (FAILSAFE schema, so
//   every scalar is a string; `json: true`, so a duplicate key silently wins). Only a truthy top-level
//   `__metadata` makes Yarn use the file at all; without it every dependency is resolved afresh.
// - Each other top-level key is `descriptor(, descriptor)*` (split on / *, */) and maps to one package whose
//   `resolution` is a locator `name@reference`. Yarn (LockfileResolver) installs that locator for every key
//   descriptor WITHOUT checking that the descriptor could produce it, and fetches it with the first fetcher
//   whose `supports()` accepts the reference (MultiFetcher order below). So the locator, not the key and not
//   `checksum` (a hash of Yarn's zip cache, never an SRI), decides what is fetched.
// - `checksum` is what Yarn verifies the fetched archive against (prefixed with `__metadata.cacheKey` when it
//   has no '/'): R58 carries it as `contentId`, which source pins bind.
// - An `npm:<version>` locator has no URL: NpmSemverFetcher builds one from the registry in .yarnrc.yml. That
//   registry, and whether an `__archiveUrl` lies under it, is the engine's R57 step (registry/effective.ts):
//   this adapter classifies by layout only.
// - `linkType` (lockfile value, upper-cased) decides building: extractBuildRequest skips every non-HARD package
//   ("Soft links don't support build scripts"). link:, portal: and workspace: are written `soft`, all else `hard`.
// - The lockfile carries no build signal (generateLockfile writes version, resolution, dependencies,
//   peerDependencies, dependenciesMeta, peerDependenciesMeta, bin, checksum, languageName, linkType,
//   conditions), so hasInstallScript is always 'unknown'.

/** Berry's parseSyml sends text matching this (its own regex) to the legacy Yarn 1 PEG parser. */
const LEGACY_V1 = /^(#.*(\r?\n))*?#\s+yarn\s+lockfile\s+v1\r?\n/i;
const ENTRY_FIELDS = new Set([
  'version',
  'resolution',
  'dependencies',
  'peerDependencies',
  'dependenciesMeta',
  'peerDependenciesMeta',
  'bin',
  'checksum',
  'languageName',
  'linkType',
  'conditions',
]);
const NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
// structUtils: descriptors (parseDescriptor) and strict locators (parseLocator(_, true)).
const DESCRIPTOR = /^(?:@([^/]+?)\/)?([^@/]+?)(?:@(.+))?$/;
const STRICT_LOCATOR = /^(?:@([^/]+?)\/)?([^@/]+?)(?:@(.+))$/;
// A strict subset of semver.valid: no `v`/`=` prefix, no whitespace, no build metadata (semver.clean drops it,
// so `npm:1.0.0+x` would fetch 1.0.0), numeric parts of at most 15 digits.
const NUM = '(?:0|[1-9][0-9]{0,14})';
const PRE_ID = `(?:${NUM}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const SEMVER = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-${PRE_ID}(?:\\.${PRE_ID})*)?$`);
// plugin-file FileResolver path ranges (`nC`).
const PATH_RANGE = /^(?:[a-zA-Z]:[\\/]|\.{0,2}\/)/;
// plugin-git gitUtils.isGitUrl (`hpt`): the patterns that cannot backtrack, verbatim; the two of the form
// `<prefix>[^#]+\/[^#]+\.git(?:#.*)?$` (quadratic on a long input) are checked by gitPathForm instead.
const GIT_URL_LINEAR = [
  /^ssh:/,
  /^git(?:\+[^:]+)?:/,
  /^(?:github:|https:\/\/github\.com\/)?(?!\.{1,2}\/)([a-zA-Z._0-9-]+)\/(?!\.{1,2}(?:#|$))([a-zA-Z._0-9-]+?)(?:\.git)?(?:#.*)?$/,
  /^https:\/\/github\.com\/(?!\.{1,2}\/)([a-zA-Z0-9._-]+)\/(?!\.{1,2}(?:#|$))([a-zA-Z0-9._-]+?)\/tarball\/(.+)?$/,
];
const HTTP_GIT_PREFIX = /^(?:git\+)?https?:/;
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;
// npm tag ranges (`Dp`) and the querystring characters `querystring.stringify` leaves unescaped.
const TAG = /^(?!v)[a-z0-9._-]+$/i;
const QS_VALUE = /^(?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-Fa-f]{2})+$/;
const COMMIT_FRAGMENT = /^commit=([0-9a-f]{40})$/;
const MAX_PATCH_DEPTH = 3;

/**
 * `^<prefix>[^#]+\/[^#]+\.git(?:#.*)?$` in one pass: the text between the prefix and the first '#' is
 * `A/B.git` with A and B non-empty, and the fragment (`.` excludes line terminators) has none.
 */
function gitPathForm(s: string, prefixLen: number): boolean {
  const hash = s.indexOf('#', prefixLen);
  if (hash >= 0 && LINE_TERMINATOR.test(s.slice(hash + 1))) return false;
  const p = hash < 0 ? s.slice(prefixLen) : s.slice(prefixLen, hash);
  if (!p.endsWith('.git')) return false;
  const q = p.slice(0, -'.git'.length);
  return q.length >= 3 && q.slice(1, -1).includes('/');
}

/** gitUtils.isGitUrl, linear in the input. */
export function berryIsGitUrl(s: string): boolean {
  if (GIT_URL_LINEAR.some((r) => r.test(s))) return true;
  const http = HTTP_GIT_PREFIX.exec(s);
  if (http !== null && gitPathForm(s, http[0].length)) return true;
  return s.startsWith('git@') && gitPathForm(s, 'git@'.length);
}
const isGitUrl = berryIsGitUrl;

/** Project.setupResolutions splits keys on the regex ` *, *`; done by hand here, since that regex is quadratic on long space runs. */
function splitKey(key: string): string[] {
  const parts = key.split(',');
  return parts.map((p, i) => {
    let a = 0;
    let b = p.length;
    if (i > 0) while (a < b && p[a] === ' ') a++;
    if (i < parts.length - 1) while (b > a && p[b - 1] === ' ') b--;
    return p.slice(a, b);
  });
}

/** plugin-http `zb`: an http(s) URL whose pathname ends in .tgz, .tar.gz or a dot-free last segment. */
function isHttpTarball(s: string): boolean {
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return false;
  }
  return (u.protocol === 'http:' || u.protocol === 'https:') && /(\.tar\.gz|\.tgz|\/[^.]+)$/.test(u.pathname);
}

/** plugin-git `normalizeRepoUrl` (without the `git` option): the form GitFetcher splits at '#'. */
function normalizeRepoUrl(url: string): string {
  return url
    .replace(/^git\+https:/, 'https:')
    .replace(
      /^(?:github:|https:\/\/github\.com\/|git:\/\/github\.com\/)?(?!\.{1,2}\/)([a-zA-Z0-9._-]+)\/(?!\.{1,2}(?:#|$))([a-zA-Z0-9._-]+?)(?:\.git)?(#.*)?$/,
      'https://github.com/$1/$2.git$3',
    )
    .replace(
      /^https:\/\/github\.com\/(?!\.{1,2}\/)([a-zA-Z0-9._-]+)\/(?!\.{1,2}(?:#|$))([a-zA-Z0-9._-]+?)\/tarball\/(.+)?$/,
      'https://github.com/$1/$2.git#$3',
    );
}

export type Family = 'workspace' | 'exec' | 'file' | 'git' | 'http' | 'link' | 'portal' | 'npm' | 'patch';
const SOFT: ReadonlySet<Family> = new Set(['workspace', 'link', 'portal']);

/**
 * The fetcher Yarn's MultiFetcher picks for a locator reference, in its order: virtual, workspace, exec,
 * tarball-file, file, git, http, jsr, link, portal, npm-http (`__archiveUrl`), npm-semver, patch. The npm
 * fetchers are narrowed to the forms checked in npmReference; virtual: and jsr: (fetched from a registry
 * scriptkitty is not configured for) are refused, as is anything no fetcher supports.
 */
export function berryLocatorKind(ref: string): Family | undefined {
  if (ref.startsWith('workspace:')) return 'workspace';
  if (ref.startsWith('exec:')) return 'exec';
  if (ref.startsWith('file:')) return 'file';
  if (isGitUrl(ref)) return 'git';
  if (isHttpTarball(ref)) return 'http';
  if (ref.startsWith('link:')) return 'link';
  if (ref.startsWith('portal:')) return 'portal';
  if (ref.startsWith('npm:')) return 'npm';
  if (ref.startsWith('patch:')) return 'patch';
  return undefined;
}

/** `npm:<semver>` (NpmSemverFetcher) or `npm:<semver>::__archiveUrl=<url>` (NpmHttpFetcher), else undefined. */
function npmReference(ref: string): { version: string; archiveUrl?: string } | undefined {
  const rest = ref.slice('npm:'.length);
  const sep = rest.indexOf('::');
  if (sep < 0) return SEMVER.test(rest) ? { version: rest } : undefined;
  const version = rest.slice(0, sep);
  const params = rest.slice(sep + 2);
  if (!SEMVER.test(version) || !params.startsWith('__archiveUrl=')) return undefined;
  const raw = params.slice('__archiveUrl='.length);
  if (!QS_VALUE.test(raw)) return undefined;
  let url: string;
  try {
    url = decodeURIComponent(raw);
  } catch {
    return undefined; // I2: a malformed escape (URIError) is a refusal, never a crash
  }
  if (!/^https?:\/\/[^/?#]/.test(url)) return undefined;
  return { version, archiveUrl: url };
}

/**
 * The families a key descriptor can resolve to, in Yarn's resolver order (workspace, exec, tarball-file,
 * file, git, http, jsr, link, portal, npm-remap, npm-semver, npm-tag, patch), with the ident the locator must
 * carry; undefined when no resolver takes it (or it is virtual:/jsr:). `remap` marks `npm:<name>@<range>`.
 */
export function berryDescriptorKinds(ident: string, range: string, depth = 0): { ident: string; families: Family[]; remap?: true } | undefined {
  if (range.startsWith('virtual:') || range.startsWith('jsr:')) return undefined;
  if (range.startsWith('workspace:')) return { ident, families: ['workspace'] };
  if (range.startsWith('exec:')) return { ident, families: ['exec'] };
  if (PATH_RANGE.test(range) || range.startsWith('file:')) return { ident, families: ['file'] };
  if (isGitUrl(range)) return { ident, families: ['git'] };
  if (isHttpTarball(range)) return { ident, families: ['http'] };
  if (range.startsWith('link:')) return { ident, families: ['link'] };
  if (range.startsWith('portal:')) return { ident, families: ['portal'] };
  if (range.startsWith('npm:')) {
    const inner = range.slice('npm:'.length);
    // NpmRemapResolver: `npm:<name>@<range>`, normalized, then resolved as that descriptor (never twice)
    const m = STRICT_LOCATOR.exec(inner);
    if (m !== null) {
      const innerIdent = identOf(m);
      if (depth > 0 || innerIdent === undefined) return undefined;
      const r = berryDescriptorKinds(innerIdent, normalizeRange(m[3]!), depth + 1);
      return r === undefined ? undefined : { ...r, remap: true };
    }
    // NpmSemverResolver (a valid range, which may also name a workspace: transparent workspaces) / NpmTagResolver
    if (SURE_RANGE.test(inner) || TAG.test(inner)) return { ident, families: ['npm', 'workspace'] };
    return undefined;
  }
  if (range.startsWith('patch:')) return { ident, families: ['patch'] };
  return undefined;
}

// A conservative subset of semver.validRange (what NpmSemverResolver and normalizeDependency consult):
// optional operator, x-ranges and partial versions (no leading zeros, at most 15 digits), prerelease and build
// on full versions, space-separated comparators, `a - b` hyphen ranges, sets joined by `||`, the empty range
// (an x/* component may only be followed by x/* components; prerelease/build only on a full version)
const XC = '[xX*]';
const PRE = `(?:-${PRE_ID}(?:\\.${PRE_ID})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?`;
const PARTIAL = `v?(?:${NUM}(?:\\.(?:${NUM}(?:\\.(?:${NUM}${PRE}|${XC}))?|${XC}(?:\\.${XC})?))?|${XC}(?:\\.${XC}(?:\\.${XC})?)?)`;
const COMPARATOR = `(?:(?:[<>]=?|=|~>?|\\^) *)?${PARTIAL}`;
const SET = `(?:${PARTIAL} +- +${PARTIAL}|${COMPARATOR}(?: +${COMPARATOR})*)`;
const SURE_RANGE = new RegExp(`^(?:${SET}(?: *\\|\\| *${SET})*)?$`);

/** Configuration.normalizeDependency: a protocol-less semver range or tag gets the default `npm:` protocol. */
function normalizeRange(range: string): string {
  return !range.includes(':') && (SURE_RANGE.test(range) || TAG.test(range)) ? `npm:${range}` : range;
}

function identOf(m: RegExpExecArray): string | undefined {
  const name = m[1] !== undefined ? `@${m[1]}/${m[2]!}` : m[2]!;
  return name.length <= 214 && NAME.test(name) ? name : undefined;
}

/** True when the URL path ends with the registry layout `/<name>/-/<basename>-<version>.tgz`. */
function registryLayout(url: string, name: string, version: string): boolean {
  let p: string;
  try {
    p = decodeURIComponent(new URL(url).pathname);
  } catch {
    return false;
  }
  const base = name.slice(name.lastIndexOf('/') + 1);
  return p.endsWith(`/${name}/-/${base}-${version}.tgz`);
}

/**
 * The commit a git locator is pinned to: GitResolver writes `<repo>#commit=<40 hex>`, and both GitFetcher
 * (clone of normalizeRepoUrl(reference) at that treeish) and the GitHub archive download read that commit.
 * Any other fragment (a branch, tag, semver range, extra `cwd`/`workspace` params selecting another directory
 * of the same commit), or a GitHub `/tarball/<x>` URL whose archive treeish is `<x>`, is not pinned (R34).
 */
function gitCommit(ref: string): string | undefined {
  if (ref.includes('/tarball/')) return undefined;
  const norm = normalizeRepoUrl(ref);
  const hash = norm.indexOf('#');
  if (hash < 0) return undefined;
  return COMMIT_FRAGMENT.exec(norm.slice(hash + 1))?.[1];
}

function parseYaml(content: string, path: string): unknown {
  try {
    return parseStrictYaml(content, { failsafe: true, yarnSubset: true });
  } catch (e) {
    if (e instanceof StrictYamlError) throw new LockfileError(`${path}: ${e.message}`);
    throw e;
  }
}

/** True for a Yarn Berry lockfile (R54): a top-level `__metadata` key. Never claims a `# yarn lockfile v1` file. */
function looksBerry(content: string): boolean {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  if (LEGACY_V1.test(content) || LEGACY_V1.test(text)) return false;
  return /^(?:__metadata|"__metadata"|'__metadata')[ \t]*:|^\? "?__metadata/m.test(text);
}

export const yarnBerryAdapter: LockfileAdapter = {
  pm: 'yarn-berry',
  filenames: ['yarn.lock'],
  accepts: looksBerry,
  parse(content, lockfilePath) {
    const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
    if (LEGACY_V1.test(content) || LEGACY_V1.test(text)) {
      throw new LockfileError(`${lockfilePath}: has a "# yarn lockfile v1" header, which Yarn Berry reads with its legacy parser`);
    }
    const doc = parseYaml(content, lockfilePath);
    if (!isObj(doc)) throw new LockfileError(`${lockfilePath}: not a lockfile mapping`);
    const meta = doc['__metadata'];
    if (!isObj(meta)) throw new LockfileError(`${lockfilePath}: missing or invalid "__metadata"`);
    for (const k of Object.keys(meta)) {
      if (k !== 'version' && k !== 'cacheKey') throw new LockfileError(`${lockfilePath}: "__metadata" has unknown field ${quoteClip(k)}`);
    }
    const lv = meta['version'];
    if (typeof lv !== 'string' || !/^[1-9][0-9]{0,2}$/.test(lv)) {
      throw new LockfileError(`${lockfilePath}: "__metadata" has invalid "version"`);
    }
    const ck = meta['cacheKey'];
    if (ck !== undefined && (typeof ck !== 'string' || ck === '')) throw new LockfileError(`${lockfilePath}: "__metadata" has invalid "cacheKey"`);
    // Project.setupResolutions normalizes the key descriptors of lockfiles up to version 6
    const legacyKeys = Number(lv) <= 6;

    let lines = new Map<string, number>();
    try {
      lines = yamlTopKeyLines(content);
    } catch {
      // cosmetic
    }

    const out: ResolvedPackage[] = [];
    const seenDescriptors = new Set<string>();
    const seenLocators = new Set<string>();
    const bases: { resolution: string; pkg: ResolvedPackage }[] = [];
    for (const [key, raw] of Object.entries(doc)) {
      if (key === '__metadata') continue;
      const bad = (what: string): LockfileError => new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} ${what}`);
      if (!isObj(raw)) throw bad('is not a mapping');
      for (const f of Object.keys(raw)) if (!ENTRY_FIELDS.has(f)) throw bad(`has unknown field ${quoteClip(f)}`);
      const str = (f: string, required: boolean): string | undefined => {
        const v = raw[f];
        if (v === undefined && !required) return undefined;
        if (typeof v !== 'string' || v === '') throw bad(`has ${v === undefined ? 'no' : 'invalid'} "${f}"`);
        return v;
      };
      const strMap = (f: string, nested: boolean): void => {
        const v = raw[f];
        if (v === undefined) return;
        if (!isObj(v)) throw bad(`has invalid "${f}"`);
        for (const x of Object.values(v)) {
          if (nested ? !isObj(x) || Object.values(x).some((y) => typeof y !== 'string') : typeof x !== 'string' || x === '') {
            throw bad(`has invalid "${f}"`);
          }
        }
      };
      const resolution = str('resolution', true)!;
      const version = str('version', true)!;
      const checksum = str('checksum', false);
      str('languageName', false);
      str('conditions', false);
      const linkType = str('linkType', true)!;
      if (linkType !== 'hard' && linkType !== 'soft') throw bad('has invalid "linkType"');
      strMap('dependencies', false);
      strMap('peerDependencies', false);
      strMap('bin', false);
      strMap('dependenciesMeta', true);
      strMap('peerDependenciesMeta', true);

      const lm = STRICT_LOCATOR.exec(resolution);
      const name = lm === null ? undefined : identOf(lm);
      if (lm === null || name === undefined || lm[3] === 'unknown') throw bad(`has an invalid "resolution" ${quoteClip(resolution)}`);
      const ref = lm[3]!;
      if (seenLocators.has(resolution)) throw bad('repeats the "resolution" of another entry');
      seenLocators.add(resolution);
      const family = berryLocatorKind(ref);
      if (family === undefined) throw bad(`has a "resolution" Yarn cannot fetch or scriptkitty cannot verify: ${quoteClip(resolution)}`);
      if (SOFT.has(family) !== (linkType === 'soft')) throw bad(`has linkType ${quoteClip(linkType)}, which Yarn never writes for a ${family} resolution`);

      // every key descriptor must be one Yarn could resolve to this locator
      const descriptors = splitKey(key);
      for (const d of descriptors) {
        const dm = DESCRIPTOR.exec(d);
        const dIdent = dm === null ? undefined : identOf(dm);
        if (dm === null || dIdent === undefined || dm[3] === undefined || dm[3] === 'unknown') throw bad(`has an invalid descriptor ${quoteClip(d)}`);
        const range = legacyKeys ? normalizeRange(dm[3]) : dm[3];
        const id = `${dIdent}@${range}`;
        if (seenDescriptors.has(id)) throw bad(`repeats the descriptor ${quoteClip(d)}`);
        seenDescriptors.add(id);
        const want = berryDescriptorKinds(dIdent, range);
        if (want === undefined || !want.families.includes(family) || want.ident !== name) {
          throw bad(`maps descriptor ${quoteClip(d)} to ${quoteClip(resolution)}, which Yarn never resolves it to`);
        }
        if (family === 'http' && range !== ref) throw bad(`maps descriptor ${quoteClip(d)} to a different URL`);
      }

      const classified = classify(name, ref, version, family, bad);
      const pkg: ResolvedPackage = {
        name,
        version: classified.version,
        source: classified.source,
        hasInstallScript: 'unknown',
        lockfile: lockfilePath,
        berryLocator: resolution,
      };
      if (family === 'patch' && classified.builtin !== true) pkg.resolved = resolution;
      else if (classified.resolved !== undefined) pkg.resolved = classified.resolved;
      if (classified.commit !== undefined) pkg.commit = classified.commit;
      // R58: Project.setupResolutions prefixes a checksum without '/' with the lockfile's cacheKey
      if (checksum !== undefined) pkg.contentId = ck !== undefined && !checksum.includes('/') ? `${ck}/${checksum}` : checksum;
      const line = lines.get(key);
      if (line !== undefined) pkg.line = line;
      out.push(pkg);
      for (const b of classified.bases) {
        bases.push({ resolution: b.resolution, pkg: { ...b.pkg, lockfile: lockfilePath, berryLocator: b.resolution, ...(line !== undefined ? { line } : {}) } });
      }
    }
    // PatchFetcher fetches the unpatched package first; it usually has its own entry, else it is emitted here.
    const emitted = new Set<string>(seenLocators);
    for (const b of bases) {
      if (emitted.has(b.resolution)) continue;
      emitted.add(b.resolution);
      out.push(b.pkg);
    }
    return out;
  },
};

interface Classified {
  source: Source;
  version: string;
  resolved?: string;
  commit?: string;
  /** R56a: a patch whose every layer applies only Yarn-builtin patches; classified as its base locator. */
  builtin?: true;
  bases: { resolution: string; pkg: Omit<ResolvedPackage, 'lockfile'> }[];
}

/** patchUtils' builtin form, checked on a path's part after its last '!' (vLe/E_t in Yarn 4.19.0). */
const BUILTIN_PATCH = /^builtin<[^>]+>$/;

/** What Yarn fetches for `name@ref` (family already routed), as a ResolvedPackage source. */
function classify(name: string, ref: string, version: string, family: Family, bad: (w: string) => LockfileError, depth = 0): Classified {
  switch (family) {
    case 'workspace':
      return { source: 'workspace', version, resolved: ref, bases: [] };
    case 'link':
    case 'portal':
      // soft: Yarn links the directory in place and never builds it
      return { source: 'link', version, resolved: ref, bases: [] };
    case 'file':
    case 'exec':
      // a repo directory or tarball, or (exec:) a repo script that generates the package at fetch time
      return { source: 'file', version, resolved: ref, bases: [] };
    case 'git': {
      const hash = ref.indexOf('#');
      const c: Classified = { source: 'git', version, resolved: hash < 0 ? ref : ref.slice(0, hash), bases: [] };
      const commit = gitCommit(ref);
      if (commit !== undefined) c.commit = commit;
      return c;
    }
    case 'http':
      return { source: 'tarball', version, resolved: ref, bases: [] };
    case 'npm': {
      const n = npmReference(ref);
      if (n === undefined) throw bad(`has an npm resolution Yarn would not fetch as written: ${quoteClip(ref)}`);
      if (n.version !== version) throw bad(`has a "version" that differs from its npm resolution`);
      if (n.archiveUrl === undefined) return { source: 'registry', version: n.version, bases: [] };
      // NpmHttpFetcher downloads __archiveUrl itself (R44: registry only when it has the registry layout; C2: the
      // engine keeps it registry only when it lies under the registry both Yarn and scriptkitty use)
      return { source: registryLayout(n.archiveUrl, name, n.version) ? 'registry' : 'tarball', version: n.version, resolved: n.archiveUrl, bases: [] };
    }
    case 'patch': {
      // patch:<source locator, URI-encoded>#<patch paths>::<params>; PatchFetcher fetches the source with the
      // normal fetchers, then applies repo-local patches (unverifiable as a whole) or, R56a, only patches
      // built into the Yarn release in use (the base locator itself).
      const body = ref.slice('patch:'.length);
      const end = body.search(/#|::/);
      let source: string;
      try {
        source = decodeURIComponent(end < 0 ? body : body.slice(0, end));
      } catch {
        throw bad('has a patch resolution with an invalid source');
      }
      if (end < 0 || body[end] !== '#') throw bad('has a patch resolution without patch paths');
      // structUtils.parseRange: the selector runs to the first '::' and is URI-decoded; patchUtils splits it on '&'
      const selEnd = body.indexOf('::', end + 1);
      let selector: string;
      try {
        selector = decodeURIComponent(selEnd < 0 ? body.slice(end + 1) : body.slice(end + 1, selEnd));
      } catch {
        throw bad('has a patch resolution with invalid patch paths');
      }
      const builtin = selector.split('&').every((p) => BUILTIN_PATCH.test(p.slice(p.lastIndexOf('!') + 1)));
      const sm = STRICT_LOCATOR.exec(source);
      const sname = sm === null ? undefined : identOf(sm);
      if (sm === null || sname === undefined || sm[3] === 'unknown' || depth >= MAX_PATCH_DEPTH) {
        throw bad(`has a patch resolution with an unsupported source ${quoteClip(source)}`);
      }
      const sref = sm[3]!;
      const sfam = berryLocatorKind(sref);
      if (sfam === undefined || SOFT.has(sfam)) throw bad(`has a patch resolution with an unsupported source ${quoteClip(source)}`);
      const base = classify(sname, sref, version, sfam, bad, depth + 1);
      // R56a: builtin only if every path of this layer is, every patch layer below is, and it patches itself
      if (builtin && sname === name && (sfam !== 'patch' || base.builtin === true)) return { ...base, builtin: true };
      const basePkg: Omit<ResolvedPackage, 'lockfile'> = { name: sname, version: base.version, source: base.source, hasInstallScript: 'unknown' };
      if (sfam === 'patch' && base.builtin !== true) basePkg.resolved = source;
      else if (base.resolved !== undefined) basePkg.resolved = base.resolved;
      if (base.commit !== undefined) basePkg.commit = base.commit;
      return { source: 'file', version, bases: [{ resolution: source, pkg: basePkg }, ...base.bases] };
    }
  }
}

// structUtils.parseRange's regex (`hst` in Yarn 4.19.0), verbatim.
const RANGE = /^([^#:]*:)?((?:(?!::)[^#])*)(?:#((?:(?!::).)*))?(?:::(.*))?$/;
// semver 7's FULL version (what semver.valid accepts, after trim): optional `v`, prerelease, build metadata.
const SV_ID = '(?:0|[1-9]\\d*|\\d*[a-zA-Z-][a-zA-Z0-9-]*)';
const SV_FULL = new RegExp(`^v?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${SV_ID}(?:\\.${SV_ID})*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

/** semver.valid (semver 7, not loose): the normalized version, or null. */
function semverValid(s: string): string | null {
  if (s.length > 256) return null;
  const m = SV_FULL.exec(s.trim());
  if (m === null || [m[1], m[2], m[3]].some((n) => Number(n) > Number.MAX_SAFE_INTEGER)) return null;
  return `${m[1]!}.${m[2]!}.${m[3]!}${m[4] !== undefined ? `-${m[4]}` : ''}`;
}

const sha512 = (t: string): string => createHash('sha512').update(t).digest('hex');

/** structUtils.parseRange of a reference: protocol, source (decoded) and selector (decoded); undefined where Yarn throws. */
function parseRange(ref: string): { protocol: string | undefined; source: string | undefined; selector: string } | undefined {
  const r = RANGE.exec(ref);
  if (r === null) return undefined;
  try {
    const source = r[3] !== undefined ? decodeURIComponent(r[2]!) : undefined;
    return { protocol: r[1], source, selector: decodeURIComponent(r[3] ?? r[2]!) };
  } catch {
    return undefined;
  }
}

/**
 * R67d: Yarn's slug for a locator (structUtils.slugifyLocator, 4.19.0), the stem of its cache zip
 * (`<slug>-<cacheKey or checksum>.zip`) and the name of its unplugged directory:
 * `<@scope-name|name>-<protocol|exotic>[-<semver.valid(selector)>]-<locatorHash[0,10]>`, where
 * locatorHash = sha512(sha512(scope + name) + reference). Undefined where Yarn throws.
 */
export function berrySlug(locator: string): string | undefined {
  const m = STRICT_LOCATOR.exec(locator);
  if (m === null || m[3] === 'unknown') return undefined;
  const range = parseRange(m[3]!);
  if (range === undefined) return undefined;
  const proto = range.protocol !== undefined ? range.protocol.replace(/:$/, '') : 'exotic';
  const version = semverValid(range.selector);
  const human = version !== null ? `${proto}-${version}` : proto;
  const ident = m[1] !== undefined ? `@${m[1]}-${m[2]!}` : m[2]!;
  return `${ident}-${human}-${sha512(`${sha512(`${m[1] ?? ''}${m[2]!}`)}${m[3]!}`).slice(0, 10)}`;
}

/**
 * The slugs of every archive Yarn takes from its cache for a locator: its own and, for a patch, those of each
 * source PatchFetcher fetches first (patchUtils.parseLocator: the decoded range source). Stops where a slug
 * cannot be told.
 */
export function berryCacheSlugs(locator: string): string[] {
  const out: string[] = [];
  let loc: string | undefined = locator;
  for (let depth = 0; loc !== undefined && depth <= MAX_PATCH_DEPTH + 1; depth++) {
    const slug = berrySlug(loc);
    if (slug === undefined) break;
    out.push(slug);
    const ref: string = STRICT_LOCATOR.exec(loc)![3]!;
    loc = ref.startsWith('patch:') ? parseRange(ref)?.source : undefined;
  }
  return out;
}
