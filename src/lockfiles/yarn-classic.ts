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
const URL_RANGE = /^(https?:|git\+|git:|file:|link:|github:|gitlab:|bitbucket:)/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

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

/** Read a "double quoted" token starting at `start` (a quote), bounded by `end`. Returns the value and the index after it. */
function readQuoted(s: string, start: number, end: number, fail: (m: string) => LockfileError): [string, number] {
  let j = start + 1;
  while (j < end && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
  if (j >= end) throw fail('has an unterminated quote');
  let v: unknown;
  try {
    v = JSON.parse(s.slice(start, j + 1));
  } catch {
    throw fail('has an invalid quoted string');
  }
  if (typeof v !== 'string') throw fail('has an invalid quoted string');
  return [v, j + 1];
}

/**
 * Hand parser for the yarn v1 format. Returns one entry per block header, in file order. Throws
 * LockfileError for bad indentation, unterminated quotes, duplicate keys in a block, or the same specifier
 * in two headers.
 */
export function parseYarnV1Blocks(content: string, path: string): YarnHeader[] {
  if (!hasHeader(content)) {
    if (/^__metadata:/m.test(content)) {
      throw new LockfileError(`${path}: this is a Yarn Berry lockfile, not a Yarn 1 (classic) lockfile`);
    }
    throw new LockfileError(`${path}: missing "${HEADER}" header`);
  }
  const out: YarnHeader[] = [];
  const seenSpec = new Set<string>();
  const n = content.length;
  let cur: YarnHeader | undefined;
  let nested: Record<string, string> | undefined;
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
    if (p < end && content[p] !== '#') {
      if (content[p] === '\t') throw fail('is indented with a tab');
      if (ind !== 0 && ind !== 2 && ind !== 4) throw fail(`has bad indentation (${ind} spaces)`);
      if (ind === 0) {
        if (content[end - 1] !== ':') throw fail('is not a block header ending in ":"');
        const specs: string[] = [];
        let j = p;
        const stop = end - 1;
        for (;;) {
          while (j < stop && content[j] === ' ') j++;
          if (j >= stop) throw fail('has an empty specifier');
          let spec: string;
          if (content[j] === '"') {
            [spec, j] = readQuoted(content, j, stop, fail);
          } else {
            const s0 = j;
            while (j < stop && content[j] !== ',') j++;
            spec = content.slice(s0, j).trimEnd();
          }
          if (spec === '') throw fail('has an empty specifier');
          while (j < stop && content[j] === ' ') j++;
          if (j < stop && content[j] !== ',') throw fail('has text after a quoted specifier');
          if (seenSpec.has(spec)) throw new LockfileError(`${where}: specifier ${quoteClip(spec)} appears twice`);
          seenSpec.add(spec);
          specs.push(spec);
          if (j >= stop) break;
          j++; // the comma
        }
        cur = { line: lineNo, specifiers: specs, fields: dict() };
        nested = undefined;
        out.push(cur);
      } else {
        if (cur === undefined) throw fail('is indented before any block header');
        // key
        let j = p;
        let key: string;
        let block = false;
        if (content[j] === '"') {
          [key, j] = readQuoted(content, j, end, fail);
          if (j < end && content[j] === ':' && j + 1 === end) {
            block = true;
            j = end;
          } else if (j < end && content[j] !== ' ') throw fail('has text after a quoted key');
        } else {
          const k0 = j;
          while (j < end && content[j] !== ' ') j++;
          key = content.slice(k0, j);
          if (j === end && key.endsWith(':')) {
            key = key.slice(0, -1);
            block = true;
          }
        }
        if (key === '') throw fail('has an empty key');
        let target: Record<string, unknown>;
        if (ind === 2) target = cur.fields;
        else if (nested !== undefined) target = nested;
        else throw fail('is indented under a field that is not a block');
        if (has(target, key)) throw new LockfileError(`${where}: duplicate key ${quoteClip(key)}`);
        if (block) {
          if (ind !== 2) throw fail('nests a block too deeply');
          const b = dict<string>();
          cur.fields[key] = b;
          nested = b;
        } else {
          while (j < end && content[j] === ' ') j++;
          if (j >= end) throw fail(`has key ${quoteClip(key)} without a value`);
          let val: string;
          if (content[j] === '"') {
            let after: number;
            [val, after] = readQuoted(content, j, end, fail);
            if (after < end) throw fail('has text after a quoted value');
          } else {
            val = content.slice(j, end).trimEnd();
          }
          target[key] = val;
          if (ind === 2) nested = undefined;
        }
      }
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

/** `name@range`, with an `npm:` alias resolved to the real package name. */
function specifierName(spec: string): { name: string; range: string } | undefined {
  const at = spec.indexOf('@', 1);
  if (at < 1) return undefined;
  const name = spec.slice(0, at);
  const range = spec.slice(at + 1);
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    if (slash < 2 || slash === name.length - 1) return undefined;
  }
  if (range.startsWith('npm:')) {
    const real = range.slice(4);
    const rat = real.indexOf('@', 1);
    const rname = rat < 0 ? real : real.slice(0, rat);
    if (rname === '' || (rname.startsWith('@') && (rname.indexOf('/') < 2 || rname.endsWith('/')))) return undefined;
    return { name: rname, range: rat < 0 ? '' : real.slice(rat + 1) };
  }
  return { name, range };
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
      let urlRange = false;
      let fileRange = false;
      let linkRange = false;
      for (const spec of h.specifiers) {
        const sn = specifierName(spec);
        if (sn === undefined) throw bad(`has an invalid specifier ${quoteClip(spec)}`);
        if (name !== undefined && name !== sn.name) throw bad('has specifiers for different package names');
        name = sn.name;
        if (URL_RANGE.test(sn.range)) urlRange = true;
        if (/^file:/i.test(sn.range)) fileRange = true;
        if (/^link:/i.test(sn.range)) linkRange = true;
      }
      const scalar = (f: string): string | undefined => {
        const v = h.fields[f];
        if (v === undefined) return undefined;
        if (typeof v !== 'string' || v === '') throw bad(`has invalid "${f}"`);
        return v;
      };
      for (const f of ['dependencies', 'optionalDependencies']) {
        const v = h.fields[f];
        if (v !== undefined && typeof v === 'string') throw bad(`has invalid "${f}"`);
      }
      const version = scalar('version');
      if (version === undefined) throw bad('has no "version"');
      const integrity = scalar('integrity');
      scalar('uid');
      const rawResolved = scalar('resolved');

      let source: Source;
      let resolved: string | undefined;
      let commit: string | undefined;
      if (rawResolved === undefined) {
        if (fileRange) source = 'file';
        else if (linkRange) source = 'link';
        else throw bad('has no "resolved"');
      } else {
        const hash = rawResolved.indexOf('#');
        let url = rawResolved;
        let frag: string | undefined;
        if (hash >= 0) {
          frag = rawResolved.slice(hash + 1);
          if (HEX40.test(frag)) url = rawResolved.slice(0, hash);
        }
        resolved = url;
        const lower = url.toLowerCase();
        const cl = CODELOAD.exec(url);
        if (lower.startsWith('file:')) source = 'file';
        else if (lower.startsWith('link:')) source = 'link';
        else if (cl) {
          source = 'git';
          if (HEX40.test(cl[1]!)) commit = cl[1]!.toLowerCase();
        } else if (lower.startsWith('git+') || lower.startsWith('git://')) {
          source = 'git';
          if (frag !== undefined && HEX40.test(frag)) commit = frag.toLowerCase();
        } else if (!SCHEME.test(url)) {
          throw bad('has an unsupported "resolved" URL');
        } else if (/^https?:\/\//i.test(url) && !urlRange && registryLayout(url, name!, version)) {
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
