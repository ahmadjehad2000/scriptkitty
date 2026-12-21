import * as path from 'node:path';
import type { ResolvedPackage, Source } from '../core/model.js';
import { quoteClip } from '../util/lines.js';
import { LockfileError, type LockfileAdapter } from './types.js';

// spec (Yarn 1.22 `yarn.lock`, a hand-written format, not YAML; fixture test/fixtures/yarn-classic/adapter):
// - first lines are comments, among them exactly `# yarn lockfile v1`. A Berry lockfile has `__metadata:` instead.
// - a block header is at column 0 and ends in ':': one or more specifiers `name@range`, comma separated,
//   each bare or "double quoted" (`"@s/n@^1.0.0", @s/n@^1.1.0:`).
// - fields are indented 2 spaces: `version "1.2.0"`, `resolved "<url>#<sha1>"`, `integrity sha512-…`.
//   `dependencies:` / `optionalDependencies:` are nested blocks whose entries are indented 4 spaces.
// - yarn.lock carries no install-script signal, so hasInstallScript is always 'unknown'.
// The input is a PR's file (attacker-controlled): every scan below is bounded to the current line, and the
// parser is strict, so any structure it does not understand is a LockfileError rather than a silent skip.

const HEADER = '# yarn lockfile v1';
const HEX40 = /^[0-9a-f]{40}$/i;
const CODELOAD = /^https:\/\/codeload\.github\.com\/[^/?#]+\/[^/?#]+\/tar\.gz\/([^/?#]+)$/i;
// yarn 1.22.22 (resolvers/index.js, exotics in this order): git, tarball, github, file, link, gitlab, gist,
// bitbucket; `isVersion` is a case-sensitive startsWith / regex on the range.
const GIT_MATCHERS = [/^git:/, /^git\+.+:/, /^ssh:/, /^https?:.+\.git$/, /^https?:.+\.git#.+/];
const GIT_HOSTS = ['github.com', 'gitlab.com', 'bitbucket.com', 'bitbucket.org'];
const GITHUB_SHORTHAND = /^[^:@%/\s.-][^:@%/\s]*[/][^:@\s/%]+(?:#.*)?$/;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
// R49: a field name is only accepted when it is one yarn writes; yarn reads `name`, `registry` etc. into its
// own package record, so an unlisted key could change what yarn installs relative to what we report.
const SCALAR_FIELDS = new Set(['version', 'resolved', 'integrity', 'uid', 'name', 'registry']);
const BLOCK_FIELDS = new Set(['dependencies', 'optionalDependencies', 'permissions', 'prebuiltVariants']);

export type YarnBlock = Record<string, string | Record<string, string>>;

export interface YarnHeader {
  /** 1-based line of the header. */
  line: number;
  specifiers: string[];
  fields: YarnBlock;
}

const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const has = (o: object, k: string): boolean => Object.hasOwn(o, k);

/** True when the leading comment block carries the `# yarn lockfile v1` marker. */
function hasHeader(content: string): boolean {
  let i = content.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = content.length;
  while (i < n) {
    let eol = content.indexOf('\n', i);
    if (eol < 0) eol = n;
    let e = eol;
    if (e > i && content[e - 1] === '\r') e--;
    if (e > i) {
      if (content[i] !== '#') return false;
      if (content.slice(i, e) === HEADER) return true;
    }
    i = eol + 1;
  }
  return false;
}

type Tok = { t: 'str'; v: string } | { t: 'colon' } | { t: 'comma' };

/**
 * Port of yarn 1.22.22's `tokenise` (lockfile/parse.js) for ONE line, from `start` to `end`. The quoted-string
 * scanner and the bare-token scanner are byte-for-byte yarn's rules, bounded to the line. Everything yarn
 * tokenises as anything other than a string, colon or comma (number, boolean, comment, invalid) is refused:
 * for such input yarn's loose parser either throws (then falls back to reading the whole file as YAML) or
 * reads it differently from this one.
 */
function tokenizeLine(s: string, start: number, end: number, fail: (m: string) => LockfileError): Tok[] {
  const toks: Tok[] = [];
  let i = start;
  while (i < end) {
    const c = s[i]!;
    if (c === ' ') {
      i++;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < end; j++) {
        if (s[j] === '"') {
          // yarn: escaped when the previous char is a backslash and the one before it is not
          const escaped = s[j - 1] === '\\' && s[j - 2] !== '\\';
          if (!escaped) break;
        }
      }
      if (j >= end) throw fail('has an unterminated quote');
      let v: unknown;
      try {
        v = JSON.parse(s.slice(i, j + 1));
      } catch {
        throw fail('has an invalid quoted string');
      }
      if (typeof v !== 'string') throw fail('has an invalid quoted string');
      toks.push({ t: 'str', v });
      i = j + 1;
    } else if (c === ':') {
      toks.push({ t: 'colon' });
      i++;
    } else if (c === ',') {
      toks.push({ t: 'comma' });
      i++;
    } else if (c === '#') {
      throw fail('has a comment after content');
    } else if (c >= '0' && c <= '9') {
      throw fail('has a number token yarn reads as a number, not a string');
    } else if (s.startsWith('true', i) || s.startsWith('false', i)) {
      throw fail('has a token yarn reads as a boolean');
    } else if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '/' || c === '.' || c === '-') {
      let j = i;
      while (j < end && s[j] !== ':' && s[j] !== ' ' && s[j] !== ',') j++;
      toks.push({ t: 'str', v: s.slice(i, j) });
      i = j;
    } else {
      throw fail('has a character yarn cannot tokenise');
    }
  }
  return toks;
}

const isStr = (t: Tok | undefined): t is { t: 'str'; v: string } => t !== undefined && t.t === 'str';

/**
 * Strict reader for the yarn v1 format (R49). It accepts only text that Yarn 1.22.22's own tokenizer and
 * parser read natively and identically: header lines `spec(, spec)*:`, level-1 lines `key "value"` or `key:`,
 * level-2 lines `key "value"` under a `key:`, comments and blank lines only BETWEEN blocks (yarn's loose
 * parser silently truncates the file at a blank or comment line inside a block). Anything else is a
 * LockfileError, so yarn's YAML fallback and its lenient quirks can never make it read something else.
 * One pass, every scan bounded to its line.
 */
export function parseYarnV1Blocks(content: string, path: string): YarnHeader[] {
  if (!hasHeader(content)) {
    if (/^__metadata:/m.test(content)) {
      throw new LockfileError(`${path}: this is a Yarn Berry lockfile, not a Yarn 1 (classic) lockfile`);
    }
    throw new LockfileError(`${path}: missing "${HEADER}" header`);
  }
  // yarn treats a bare CR as a newline; we do not, so a CR that is not part of CRLF is refused outright.
  for (let c = content.indexOf('\r'); c >= 0; c = content.indexOf('\r', c + 1)) {
    if (content[c + 1] !== '\n') throw new LockfileError(`${path}: contains a carriage return that is not part of a CRLF line ending`);
  }
  const out: YarnHeader[] = [];
  const seenSpec = new Set<string>();
  const n = content.length;
  let cur: YarnHeader | undefined;
  let nested: Record<string, string> | undefined;
  let gap = false; // a blank or comment line since the last content line
  let lineNo = 0;
  let i = content.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i <= n) {
    let eol = content.indexOf('\n', i);
    if (eol < 0) eol = n;
    lineNo++;
    let end = eol;
    if (end > i && content[end - 1] === '\r') end--;
    const where = `${path}:${lineNo}`;
    const fail = (m: string): LockfileError => new LockfileError(`${where}: line ${m}`);
    let ind = 0;
    while (i + ind < end && content[i + ind] === ' ') ind++;
    const p = i + ind;
    if (p >= end) {
      if (ind > 0) throw fail('is whitespace only');
      gap = true; // blank
    } else if (content[p] === '#') {
      if (ind > 0) throw fail('has an indented comment');
      gap = true;
    } else {
      if (ind % 2 !== 0) throw fail(`has bad indentation (${ind} spaces)`);
      const level = ind / 2;
      if (level > 2) throw fail(`has bad indentation (${ind} spaces)`);
      const toks = tokenizeLine(content, p, end, fail);
      if (level === 0) {
        // STRING (COMMA STRING)* COLON
        const specs: string[] = [];
        let k = 0;
        for (;;) {
          const t = toks[k++];
          if (!isStr(t) || t.v === '') throw fail('is not a block header of specifiers ending in ":"');
          specs.push(t.v);
          const sep = toks[k++];
          if (sep?.t === 'comma') continue;
          if (sep?.t === 'colon' && k === toks.length) break;
          throw fail('is not a block header of specifiers ending in ":"');
        }
        for (const spec of specs) {
          if (seenSpec.has(spec)) throw new LockfileError(`${where}: specifier ${quoteClip(spec)} appears twice`);
          seenSpec.add(spec);
        }
        cur = { line: lineNo, specifiers: specs, fields: dict() };
        nested = undefined;
        out.push(cur);
      } else {
        if (cur === undefined) throw fail('is indented before any block header');
        if (gap) throw fail('follows a blank or comment line inside a block');
        const k0 = toks[0];
        const k1 = toks[1];
        if (!isStr(k0) || k0.v === '' || toks.length !== 2 || k1 === undefined) {
          throw fail('is not `key "value"` or `key:`');
        }
        const key = k0.v;
        let target: Record<string, unknown>;
        if (level === 1) target = cur.fields;
        else if (nested !== undefined) target = nested;
        else throw fail('is indented under a field that is not a block');
        if (has(target, key)) throw new LockfileError(`${where}: duplicate key ${quoteClip(key)}`);
        if (k1.t === 'colon') {
          if (level !== 1) throw fail('nests a block too deeply');
          const b = dict<string>();
          cur.fields[key] = b;
          nested = b;
        } else if (k1.t === 'str') {
          target[key] = k1.v;
          if (level === 1) nested = undefined;
        } else throw fail('is not `key "value"` or `key:`');
      }
      gap = false;
    }
    i = eol + 1;
  }
  return out;
}

/** The yarn v1 file as `specifier -> fields` (specifiers sharing a header share one fields object). */
export function parseYarnV1(content: string, path = 'yarn.lock'): Record<string, YarnBlock> {
  const out = dict<YarnBlock>();
  for (const h of parseYarnV1Blocks(content, path)) for (const s of h.specifiers) out[s] = h.fields;
  return out;
}

const validName = (n: string): boolean => n.length <= 214 && NAME.test(n);

/** `name@range`, with an `npm:` / `yarn:` alias resolved to the real package name. */
function specifierName(spec: string): { name: string; range: string; raw: string } | undefined {
  const at = spec.indexOf('@', 1);
  if (at < 1) return undefined;
  const name = spec.slice(0, at);
  const range = spec.slice(at + 1);
  if (!validName(name)) return undefined;
  // `npm:` and `yarn:` are both alias protocols (RegistryResolver, cli.js module 529) naming the real package
  if (range.startsWith('npm:') || range.startsWith('yarn:')) {
    const real = range.slice(range.indexOf(':') + 1);
    const rat = real.indexOf('@', 1);
    const rname = rat < 0 ? real : real.slice(0, rat);
    if (!validName(rname)) return undefined;
    return { name: rname, range: rat < 0 ? '' : real.slice(rat + 1), raw: range };
  }
  return { name, range, raw: range };
}

// Node's legacy url.parse (lib/url.js), which yarn's GitResolver.isVersion runs on every range: only the
// parts that decide `hostname` and `path`. Two variants, since yarn runs on whatever Node is installed:
// `modern` (Node >= 20: hostname cut only at / \ # ? :, ws/wss slashed, tab/CR/LF dropped from the host)
// and the older one (hostname cut at the first char outside [A-Za-z0-9.+_-] and ASCII).
const LEGACY_PROTO = /^[a-z0-9.+-]+:/i;
const LEGACY_SIMPLE_PATH = /^(\/\/?(?!\/)[^?\s]*)(\?[^\s]*)?$/;
const LEGACY_USER_HOST = /^\/\/[^@/]+@[^@/]+/;
const SLASHED_OLD = ['http', 'https', 'ftp', 'gopher', 'file'].flatMap((p) => [p, `${p}:`]);
const SLASHED_MODERN = new Set([...SLASHED_OLD, 'ws', 'ws:', 'wss', 'wss:']);
const SLASHED = { modern: SLASHED_MODERN, old: new Set(SLASHED_OLD) };
const NON_HOST = new Set([' ', '"', '%', "'", ';', '<', '>', '\\', '^', '`', '{', '|', '}']);
const OLD_HOST_CHAR = /^[A-Za-z0-9.+_-]$/;

/** `hostname` and `path` (pathname + search) as legacy url.parse computes them; undefined when it finds no host. */
function legacyHostPath(url: string, modern: boolean): { hostname: string; path: string; nonAscii: boolean } | undefined {
  const ws = (c: number): boolean =>
    modern ? c < 33 || c === 0xa0 || c === 0xfeff : c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 0xa0 || c === 0xfeff;
  let a = 0;
  let b = url.length;
  while (a < b && ws(url.charCodeAt(a))) a++;
  while (b > a && ws(url.charCodeAt(b - 1))) b--;
  // backslashes before the first ? or # become slashes
  let rest = '';
  let split = false;
  let hasAt = false;
  let hasHash = false;
  for (let i = a; i < b; i++) {
    const c = url[i]!;
    if (!split) {
      if (c === '@') hasAt = true;
      else if (c === '#') hasHash = split = true;
      else if (c === '?') split = true;
      else if (c === '\\') {
        rest += '/';
        continue;
      }
    } else if (c === '#') hasHash = true;
    rest += c;
  }
  if (!hasHash && !hasAt && LEGACY_SIMPLE_PATH.test(rest)) return undefined;
  const pm = LEGACY_PROTO.exec(rest);
  const proto = pm?.[0];
  if (proto !== undefined) rest = rest.slice(proto.length);
  const lower = proto?.toLowerCase();
  const hostless = lower === 'javascript:';
  let slashes = false;
  if (proto !== undefined || LEGACY_USER_HOST.test(rest)) {
    slashes = rest.startsWith('//');
    if (slashes && !hostless) rest = rest.slice(2);
  }
  const slashed = modern ? SLASHED.modern : SLASHED.old;
  if (hostless || !(slashes || (proto !== undefined && !slashed.has(proto)))) return undefined;
  let at = -1;
  let nonHost = -1;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    if (modern && (c === '\t' || c === '\n' || c === '\r')) {
      rest = rest.slice(0, i) + rest.slice(i + 1);
      i--;
    } else if (NON_HOST.has(c) || c === '\t' || c === '\n' || c === '\r') {
      if (nonHost === -1) nonHost = i;
    } else if (c === '#' || c === '/' || c === '?') {
      if (nonHost === -1) nonHost = i;
      break;
    } else if (c === '@') {
      at = i;
      nonHost = -1;
    }
  }
  let host = nonHost === -1 ? rest.slice(at + 1) : rest.slice(at + 1, nonHost);
  rest = nonHost === -1 ? '' : rest.slice(nonHost);
  const port = /:[0-9]*$/.exec(host);
  if (port) host = host.slice(0, host.length - port[0].length);
  let hostname = host;
  const ipv6 = hostname.startsWith('[') && hostname.endsWith(']');
  if (!ipv6) {
    for (let i = 0; i < hostname.length; i++) {
      const c = hostname[i]!;
      const ok = modern ? !'/\\#?:'.includes(c) : OLD_HOST_CHAR.test(c) || c.charCodeAt(0) > 127;
      if (!ok) {
        rest = `/${hostname.slice(i)}${rest}`;
        hostname = hostname.slice(0, i);
        break;
      }
    }
  }
  const nonAscii = /[^\x00-\x7f]/.test(hostname);
  hostname = hostname.length > 255 ? '' : hostname.toLowerCase();
  if (ipv6) hostname = hostname.slice(1, -1);
  const hash = rest.indexOf('#');
  let p = hash < 0 ? rest : rest.slice(0, hash);
  if (p === '' && hostname !== '' && slashed.has(lower!)) p = '/';
  return { hostname, path: p, nonAscii };
}

/**
 * GitResolver.isVersion's host rule: legacy url.parse finds a GIT_HOSTS hostname and a 2-segment path, for
 * ANY scheme (m1). 'ambiguous' when the Node variants disagree or a non-ASCII host (which url.parse maps
 * through IDNA, e.g. fullwidth letters to `github.com`) has a 2-segment path: refused, never guessed.
 */
function gitHostVerdict(raw: string): 'git' | 'ambiguous' | undefined {
  const verdict = (modern: boolean): { git: boolean; maybe: boolean } => {
    const u = legacyHostPath(raw, modern);
    if (u === undefined || u.path === '') return { git: false, maybe: false };
    const two = u.path.split('/').filter((x) => x !== '').length === 2;
    return { git: two && GIT_HOSTS.includes(u.hostname), maybe: two && u.nonAscii };
  };
  const m = verdict(true);
  const o = verdict(false);
  if (m.git && o.git) return 'git';
  if (m.git || o.git || m.maybe || o.maybe) return 'ambiguous';
  return undefined;
}

/** 'git' is GitResolver (git URLs, and gist, which forks to it); 'hosted-git' the hosted resolvers (github, gitlab, bitbucket). */
export type YarnRangeKind = 'git' | 'hosted-git' | 'tarball' | 'file' | 'link' | 'other' | 'ambiguous';

/**
 * How yarn 1.22.22 routes a dependency range: getExoticResolver's resolvers in their order (git, tarball,
 * github, file, link, gitlab, gist, bitbucket), each `isVersion` case-sensitive as yarn writes it; 'other' is
 * the npm resolver (registry ranges, dist-tags, `npm:` / `yarn:` aliases). FileResolver also takes `./` `../` and
 * absolute paths; they are matched under POSIX and win32 rules alike (`.\x`, `\x`, `C:\x`, `C:/x`, UNC),
 * since yarn on Windows reads those from disk too.
 */
export function yarnRangeKind(raw: string): YarnRangeKind {
  if (GIT_MATCHERS.some((m) => m.test(raw))) return 'git';
  const host = gitHostVerdict(raw);
  if (host !== undefined) return host;
  if (raw.startsWith('http://') || raw.startsWith('https://')) return 'tarball';
  if (!raw.includes('@') && (raw.endsWith('.tgz') || raw.endsWith('.tar.gz'))) return raw.startsWith('file:') ? 'file' : 'tarball';
  if (raw.startsWith('github:') || GITHUB_SHORTHAND.test(raw)) return 'hosted-git';
  if (raw.startsWith('file:') || /^\.{1,2}[\\/]/.test(raw) || path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw)) return 'file';
  if (raw.startsWith('link:')) return 'link';
  // m2: GistResolver forks to GitResolver (getLocked('git')): a gist range is fetched by git at its commit
  if (raw.startsWith('gist:')) return 'git';
  if (raw.startsWith('gitlab:') || raw.startsWith('bitbucket:')) return 'hosted-git';
  return 'other';
}

// A conservative subset of what semver.validRange accepts: x-ranges and partial versions (numbers of at
// most 9 digits, no leading zeros), optional operator, space-separated comparators, `a - b` hyphen ranges,
// sets joined by ` || `, and the empty range. Anything else that yarn routes to the npm resolver may be
// read as a directory (see localShadow), so a miss here only costs a lookup.
const XR = '(?:0|[1-9][0-9]{0,8}|[xX*])';
const PARTIAL = `${XR}(?:\\.${XR}){0,2}`;
const COMPARATOR = `(?:[<>]=?|=|~|\\^)?${PARTIAL}`;
const SET = `(?:${PARTIAL} - ${PARTIAL}|${COMPARATOR}(?: ${COMPARATOR})*)`;
const SURE_SEMVER_RANGE = new RegExp(`^(?:${SET}(?: \\|\\| ${SET})*)?$`);

/**
 * R51: yarn's PackageRequest.normalizeRange turns a range with no ':' and no '@', no exotic resolver and
 * no valid semver range into `file:<range>` when `<cwd>/<range>/package.json` exists. The ruling's filter
 * (not purely semver-charset) is widened to "not surely a valid range": `.`, `..`, `1.2.3.4` or `01.2.3`
 * use only semver characters, are invalid ranges, and are read from disk.
 */
const shadowable = (raw: string, kind: YarnRangeKind): boolean =>
  kind === 'other' && !raw.includes(':') && !raw.includes('@') && !SURE_SEMVER_RANGE.test(raw);

/** The directory a 'file' range names (`file:` prefix dropped). */
const localPath = (raw: string): string => (raw.startsWith('file:') ? raw.slice(5) : raw);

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

export const yarnClassicAdapter: LockfileAdapter = {
  pm: 'yarn-classic',
  filenames: ['yarn.lock'],
  accepts: hasHeader,
  parse(content, lockfilePath) {
    const out: ResolvedPackage[] = [];
    for (const h of parseYarnV1Blocks(content, lockfilePath)) {
      const bad = (what: string): LockfileError =>
        new LockfileError(`${lockfilePath}:${h.line}: entry ${quoteClip(h.specifiers[0]!)} ${what}`);
      let name: string | undefined;
      const kinds = new Set<YarnRangeKind>();
      // R50: the directory each local specifier names (`file:../a` and `../a` name the same one)
      const localRanges = new Set<string>();
      const shadows: string[] = [];
      const headerNames = new Set<string>();
      for (const spec of h.specifiers) {
        headerNames.add(spec.slice(0, spec.indexOf('@', 1)));
        const sn = specifierName(spec);
        if (sn === undefined) throw bad(`has an invalid specifier ${quoteClip(spec)}`);
        if (name !== undefined && name !== sn.name) throw bad('has specifiers for different package names');
        name = sn.name;
        headerNames.add(sn.name);
        const kind = yarnRangeKind(sn.raw);
        if (kind === 'ambiguous') throw bad(`has a range yarn may route to a git host: ${quoteClip(sn.raw)}`);
        kinds.add(kind);
        localRanges.add(kind === 'file' ? `file:${localPath(sn.raw)}` : sn.raw);
        if (shadowable(sn.raw, kind) && !shadows.includes(sn.raw)) shadows.push(sn.raw);
      }
      for (const [f, v] of Object.entries(h.fields)) {
        const isBlock = typeof v !== 'string';
        if (isBlock ? !BLOCK_FIELDS.has(f) : !SCALAR_FIELDS.has(f)) {
          throw bad(has(h.fields, f) && (BLOCK_FIELDS.has(f) || SCALAR_FIELDS.has(f)) ? `has invalid "${f}"` : `has unknown field ${quoteClip(f)}`);
        }
      }
      const scalar = (f: string, allowEmpty = false): string | undefined => {
        const v = h.fields[f];
        if (v === undefined) return undefined;
        if (typeof v !== 'string' || (v === '' && !allowEmpty)) throw bad(`has invalid "${f}"`);
        return v;
      };
      const version = scalar('version');
      if (version === undefined) throw bad('has no "version"');
      const integrity = scalar('integrity');
      scalar('uid', true);
      const nameField = scalar('name');
      if (nameField !== undefined && !headerNames.has(nameField)) throw bad(`has a "name" that differs from its specifiers`);
      const registry = scalar('registry');
      if (registry !== undefined && registry !== 'npm' && registry !== 'yarn') throw bad('has an unsupported "registry"');
      const rawResolved = scalar('resolved');

      let source: Source;
      let resolved: string | undefined;
      let commit: string | undefined;
      // R50: 'file' / 'link' only when yarn itself routes EVERY specifier in the header to that resolver
      // (yarnRangeKind), and `resolved`, when present, agrees. Never from `resolved` alone.
      const only = kinds.size === 1 ? [...kinds][0]! : undefined;
      const mismatch = (): LockfileError => bad('has a "resolved" that does not match how yarn routes its specifiers');
      if (rawResolved === undefined) {
        // R48/N1: without `resolved`, EVERY specifier must be file: (or every one link:), else yarn would
        // resolve the registry ones from the packument without any pin.
        if (only === 'file') source = 'file';
        else if (only === 'link') source = 'link';
        else throw bad('has no "resolved"');
        if (localRanges.size !== 1) throw bad('has different file:/link: ranges and no "resolved"');
        resolved = [...localRanges][0]!;
      } else {
        const hash = rawResolved.indexOf('#');
        let url = rawResolved;
        let frag: string | undefined;
        if (hash >= 0) {
          frag = rawResolved.slice(hash + 1);
          if (HEX40.test(frag)) url = rawResolved.slice(0, hash);
        }
        resolved = url;
        const sha = frag !== undefined && HEX40.test(frag) ? frag.toLowerCase() : undefined;
        const cl = CODELOAD.exec(url);
        if (only === 'file') {
          // C1: a path range (`../a`, `/abs`, `C:\a`) is a file range too; `resolved` must name its directory
          const dir = `file:${localPath(url)}`;
          if (localRanges.size !== 1 || !localRanges.has(dir)) throw mismatch();
          source = 'file';
          resolved = dir;
        } else if (url.startsWith('file:')) {
          throw mismatch();
        } else if (url.startsWith('link:')) {
          if (only !== 'link' || localRanges.size !== 1 || !localRanges.has(url) || hash >= 0) throw mismatch();
          source = 'link';
        } else if (kinds.has('file') || kinds.has('link')) {
          throw mismatch();
        } else if (cl || url.startsWith('git+') || url.startsWith('git://')) {
          // codeload is GitHub's archive of that commit; git+/git:// are fetched by git at the fragment
          if ([...kinds].every((k) => k === 'git' || k === 'hosted-git')) {
            source = 'git';
            if (cl) {
              if (HEX40.test(cl[1]!)) commit = cl[1]!.toLowerCase();
            } else if (sha !== undefined) commit = sha;
          } else if (only === 'tarball' && cl) source = 'tarball';
          else throw mismatch();
        } else if (!SCHEME.test(url)) {
          throw bad('has an unsupported "resolved" URL');
        } else if (only === 'git' && sha !== undefined) {
          // m2: yarn's GitResolver clones `resolved` at its commit (e.g. `https://h/r.git#<sha>`). Not for
          // hosted-git (s1): HostedGitResolver uses getLocked('tarball') and the fragment is the tarball's SHA-1.
          source = 'git';
          commit = sha;
        } else if (/^https?:\/\//.test(url) && only === 'other' && registryLayout(url, name!, version)) {
          source = 'registry';
        } else source = 'tarball';
      }

      const pkg: ResolvedPackage = {
        name: name!,
        version,
        source,
        hasInstallScript: 'unknown',
        lockfile: lockfilePath,
        line: h.line,
      };
      if (resolved !== undefined) pkg.resolved = resolved;
      if (integrity !== undefined) pkg.integrity = integrity;
      if (commit !== undefined) pkg.commit = commit;
      if (shadows.length > 0) pkg.localShadow = shadows;
      out.push(pkg);
    }
    return out;
  },
};
