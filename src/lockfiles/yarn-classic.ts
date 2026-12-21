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

/** `name@range`, with an `npm:` alias resolved to the real package name. */
function specifierName(spec: string): { name: string; range: string; raw: string } | undefined {
  const at = spec.indexOf('@', 1);
  if (at < 1) return undefined;
  const name = spec.slice(0, at);
  const range = spec.slice(at + 1);
  if (!validName(name)) return undefined;
  if (range.startsWith('npm:')) {
    const real = range.slice(4);
    const rat = real.indexOf('@', 1);
    const rname = rat < 0 ? real : real.slice(0, rat);
    if (!validName(rname)) return undefined;
    return { name: rname, range: rat < 0 ? '' : real.slice(rat + 1), raw: range };
  }
  return { name, range, raw: range };
}

type RangeKind = 'git' | 'tarball' | 'file' | 'link' | 'other';

/** How yarn 1.22.22 routes a dependency range (`npm:` aliases go to the npm resolver). */
function rangeKind(raw: string): RangeKind {
  if (raw.startsWith('npm:')) return 'other';
  if (GIT_MATCHERS.some((m) => m.test(raw))) return 'git';
  if (/^https?:/.test(raw)) {
    try {
      const u = new URL(raw);
      if (GIT_HOSTS.includes(u.hostname) && u.pathname.split('/').filter((x) => x !== '').length === 2) return 'git';
    } catch {
      // not a URL
    }
  }
  if (raw.startsWith('http://') || raw.startsWith('https://')) return 'tarball';
  if (!raw.includes('@') && (raw.endsWith('.tgz') || raw.endsWith('.tar.gz'))) return raw.startsWith('file:') ? 'file' : 'tarball';
  if (raw.startsWith('github:') || GITHUB_SHORTHAND.test(raw)) return 'git';
  if (raw.startsWith('file:')) return 'file';
  if (raw.startsWith('link:')) return 'link';
  if (raw.startsWith('gitlab:') || raw.startsWith('gist:') || raw.startsWith('bitbucket:')) return 'git';
  return 'other';
}

/** True when the URL path ends with the registry layout `/<name>/-/<basename>-<version>.tgz`. */
function registryLayout(url: string, name: string, version: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return false;
  }
  const base = name.slice(name.lastIndexOf('/') + 1);
  return path.endsWith(`/${name}/-/${base}-${version}.tgz`);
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
      const kinds = new Set<RangeKind>();
      const localRanges = new Set<string>();
      const headerNames = new Set<string>();
      for (const spec of h.specifiers) {
        headerNames.add(spec.slice(0, spec.indexOf('@', 1)));
        const sn = specifierName(spec);
        if (sn === undefined) throw bad(`has an invalid specifier ${quoteClip(spec)}`);
        if (name !== undefined && name !== sn.name) throw bad('has specifiers for different package names');
        name = sn.name;
        headerNames.add(sn.name);
        kinds.add(rangeKind(sn.raw));
        localRanges.add(sn.raw);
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
      // R50: 'file' / 'link' only when yarn itself treats EVERY specifier in the header as that protocol
      // (case-sensitive), and `resolved`, when present, agrees. Never from `resolved` alone.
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
        const cl = CODELOAD.exec(url);
        if (url.startsWith('file:')) {
          if (only !== 'file' || localRanges.size !== 1 || !localRanges.has(url)) throw mismatch();
          source = 'file';
        } else if (url.startsWith('link:')) {
          if (only !== 'link' || localRanges.size !== 1 || !localRanges.has(url) || hash >= 0) throw mismatch();
          source = 'link';
        } else if (kinds.has('file') || kinds.has('link')) {
          throw mismatch();
        } else if (cl || url.startsWith('git+') || url.startsWith('git://')) {
          if (only === 'git') {
            source = 'git';
            if (cl) {
              if (HEX40.test(cl[1]!)) commit = cl[1]!.toLowerCase();
            } else if (frag !== undefined && HEX40.test(frag)) commit = frag.toLowerCase();
          } else if (only === 'tarball' && cl) source = 'tarball';
          else throw mismatch();
        } else if (!SCHEME.test(url)) {
          throw bad('has an unsupported "resolved" URL');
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
      out.push(pkg);
    }
    return out;
  },
};
