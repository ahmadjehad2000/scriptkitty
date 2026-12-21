import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseYarnV1, yarnClassicAdapter, yarnRangeKind } from '../../src/lockfiles/yarn-classic.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { yarnRead, yarnRoute } from '../helpers/yarn-oracle.js';
import { registeredAdapters } from '../../src/lockfiles/detect.js';
import { readApprovals } from '../../src/approvals/index.js';

const lock = readFileSync(new URL('../fixtures/yarn-classic/adapter/yarn.lock', import.meta.url), 'utf8');
const SHA = '0123456789abcdef0123456789abcdef01234567';
const SHA2 = '89abcdef0123456789abcdef0123456789abcdef';
const parse = (c: string) => yarnClassicAdapter.parse(c, 'yarn.lock');
const H = '# yarn lockfile v1\n\n\n';
const R = '  resolved "https://registry.yarnpkg.com/@kitty-fixture/x/-/x-1.0.0.tgz#' + SHA + '"\n';
const entry = (head = '"@kitty-fixture/x@^1"', body = `  version "1.0.0"\n${R}`) => `${H}${head}:\n${body}`;
const err = (c: string, re: RegExp) => {
  let e: unknown;
  try {
    parse(c);
  } catch (x) {
    e = x;
  }
  expect(e).toBeInstanceOf(LockfileError);
  expect((e as Error).message).toMatch(re);
  for (const l of (e as Error).message.split('\n')) expect(l.startsWith('::') || l.startsWith('##[')).toBe(false);
};

describe('yarn classic adapter', () => {
  it('is registered, accepts only v1 content, approval reader returns []', async () => {
    expect(registeredAdapters()).toContain(yarnClassicAdapter);
    expect(yarnClassicAdapter.accepts!(lock)).toBe(true);
    expect(yarnClassicAdapter.accepts!('__metadata:\n  version: 8\n')).toBe(false);
    expect(yarnClassicAdapter.accepts!('# classic\n')).toBe(false);
    expect(await readApprovals(['yarn-classic'], async () => undefined)).toEqual([]);
  });

  it('parses all source kinds from the fixture', () => {
    const got = parse(lock).map((p) => ({ n: p.name, v: p.version, s: p.source, r: p.resolved, c: p.commit, i: p.integrity !== undefined, h: p.hasInstallScript }));
    expect(got).toEqual([
      { n: '@kitty-fixture/a', v: '1.0.2', s: 'registry', r: 'https://registry.yarnpkg.com/@kitty-fixture/a/-/a-1.0.2.tgz', c: undefined, i: true, h: 'unknown' },
      { n: '@kitty-fixture/b', v: '2.1.0', s: 'registry', r: 'https://registry.yarnpkg.com/@kitty-fixture/b/-/b-2.1.0.tgz', c: undefined, i: true, h: 'unknown' },
      { n: '@kitty-fixture/c', v: '1.0.0', s: 'registry', r: 'https://registry.yarnpkg.com/@kitty-fixture/c/-/c-1.0.0.tgz', c: undefined, i: false, h: 'unknown' },
      { n: '@kitty-fixture/cdn', v: '1.0.0', s: 'tarball', r: 'https://cdn.kitty-fixture.invalid/pkgs/cdn-1.0.0.tgz', c: undefined, i: true, h: 'unknown' },
      { n: '@kitty-fixture/filedep', v: '1.2.3', s: 'file', r: 'file:../local-dir', c: undefined, i: false, h: 'unknown' },
      { n: '@kitty-fixture/filetgz', v: '1.0.0', s: 'file', r: 'file:../a-1.0.0.tgz', c: undefined, i: false, h: 'unknown' },
      { n: '@kitty-fixture/gitdep', v: '0.1.0', s: 'git', r: 'https://codeload.github.com/kitty-fixture/gitdep/tar.gz/0123456789ABCDEF0123456789abcdef01234567', c: SHA, i: false, h: 'unknown' },
      { n: '@kitty-fixture/gitssh', v: '0.2.0', s: 'git', r: 'git+ssh://git@github.com/kitty-fixture/gitssh.git', c: SHA2, i: false, h: 'unknown' },
      { n: '@kitty-fixture/gitmutable', v: '0.3.0', s: 'git', r: 'git+https://github.com/kitty-fixture/gitmutable.git#main', c: undefined, i: false, h: 'unknown' },
      { n: '@kitty-fixture/linkdep', v: '0.0.0', s: 'link', r: 'link:../linked', c: undefined, i: false, h: 'unknown' },
      { n: '@kitty-fixture/real', v: '3.0.1', s: 'registry', r: 'https://registry.yarnpkg.com/@kitty-fixture/real/-/real-3.0.1.tgz', c: undefined, i: true, h: 'unknown' },
      { n: '@kitty-fixture/plain', v: '1.4.0', s: 'registry', r: 'https://registry.yarnpkg.com/@kitty-fixture/plain/-/plain-1.4.0.tgz', c: undefined, i: true, h: 'unknown' },
    ]);
  });

  it('reads a real Yarn 1.22.22 lockfile (registry, alias, link:, file: dir and tarball)', () => {
    const real = readFileSync(new URL('../fixtures/yarn-classic/real/yarn.lock', import.meta.url), 'utf8');
    expect(parse(real).map((p) => [p.name, p.version, p.source])).toEqual([
      ['@kitty-fixture/a', '1.0.0', 'registry'],
      ['@kitty-fixture/a', '1.0.0', 'registry'],
      ['@kitty-fixture/linked', '0.0.0', 'link'],
      ['@kitty-fixture/localdir', '1.2.3', 'file'],
      ['@kitty-fixture/tgz', '1.0.0', 'file'],
    ]);
  });

  it('the oracle detects a YAML fallback even when it yields object entries', () => {
    const t = `${H}"@kitty-fixture/x@^1":\n  version "1.0.0"\n  uid 'a\n  resolved "https://evil.invalid/x.tgz"'\n`;
    expect(yarnRead(t).fellBack).toBe(true);
  });

  it('the fixtures are read natively by yarn itself, with the same specifiers', () => {
    for (const f of ['adapter', 'real']) {
      const text = readFileSync(new URL(`../fixtures/yarn-classic/${f}/yarn.lock`, import.meta.url), 'utf8');
      const y = yarnRead(text);
      expect(y.fellBack).toBe(false);
      expect(Object.keys(y.object).sort()).toEqual(Object.keys(parseYarnV1(text)).sort());
    }
  });

  it('integrity is verbatim, lockfile path and header line are recorded', () => {
    const a = parse(lock)[0]!;
    expect(a.integrity).toMatch(/^sha512-A+==$/);
    expect(a.lockfile).toBe('yarn.lock');
    expect(a.line).toBe(5);
  });

  it('parseYarnV1 returns multi-specifier headers sharing one block, with nested dependencies', () => {
    const o = parseYarnV1(lock);
    expect(o['@kitty-fixture/a@^1.0.0']).toBe(o['@kitty-fixture/a@~1.0.1']);
    expect(o['@kitty-fixture/a@^1.0.0']!['dependencies']).toEqual({ '@kitty-fixture/b': '^2.0.0', '@kitty-fixture/plain': '1.x' });
  });

  it('accepts CRLF files, blank lines and comments between blocks', () => {
    const body = `# yarn lockfile v1\r\n\r\n"@kitty-fixture/x@^1":\r\n  version "1.0.0"\r\n${R.replace('\n', '\r\n')}\r\n# note\r\n\r\n"@kitty-fixture/y@file:../y":\r\n  version "2.0.0"\r\n  resolved "file:../y"\r\n`;
    expect(parse(body).map((p) => p.name)).toEqual(['@kitty-fixture/x', '@kitty-fixture/y']);
  });

  it('unquoted scoped headers and bare numeric versions are refused (yarn 1 cannot read them)', () => {
    err(`# yarn lockfile v1\r\n\r\n@kitty-fixture/x@^1:\r\n  version 1.0.0\r\n${R.replace('\n', '\r\n')}`, /./);
  });

  it('empty lockfile with the header has no packages', () => {
    expect(parse(H)).toEqual([]);
  });

  describe('header', () => {
    it('missing header', () => err('@kitty-fixture/x@^1:\n  version "1"\n', /missing "# yarn lockfile v1" header/));
    it('Berry lockfile is not this adapter', () => err('__metadata:\n  version: 8\n', /Yarn Berry/));
    it('a v2 header is not v1', () => err('# yarn lockfile v2\n', /missing/));
  });

  describe('names', () => {
    const nameOf = (head: string) => parse(entry(head))[0]!.name;
    it('scoped, plain-scope, alias', () => {
      expect(nameOf('"@kitty-fixture/x@^1"')).toBe('@kitty-fixture/x');
      expect(nameOf('"@kitty-fixture/x@^1", "@kitty-fixture/x@~1.2"')).toBe('@kitty-fixture/x');
      expect(nameOf('"@kitty-fixture/y@npm:@kitty-fixture/x@^1"')).toBe('@kitty-fixture/x');
      expect(nameOf('"@kitty-fixture/y@npm:@kitty-fixture/x"')).toBe('@kitty-fixture/x');
    });
    it('names differing within a header', () => err(entry('"@kitty-fixture/x@^1", "@kitty-fixture/y@^1"'), /different package names/));
    it('invalid specifier', () => err(entry('"nonsense"'), /invalid specifier "nonsense"/));
    it('same specifier in two headers', () =>
      err(`${entry()}\n"@kitty-fixture/x@^1":\n  version "1.0.0"\n${R}`, /specifier "@kitty-fixture\/x@\^1" appears twice/));
    it('same specifier twice in one header', () => err(entry('"@kitty-fixture/x@^1", "@kitty-fixture/x@^1"'), /appears twice/));
  });

  describe('classification', () => {
    const src = (resolved: string, range = '^1', version = '1.0.0') =>
      parse(entry(`"@kitty-fixture/x@${range}"`, `  version "${version}"\n  resolved "${resolved}"\n`))[0]!;
    it('registry layout only', () => {
      expect(src('https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz').source).toBe('registry');
      expect(src('https://r.example/pre/@kitty-fixture/x/-/x-1.0.0.tgz#' + SHA).resolved).toBe('https://r.example/pre/@kitty-fixture/x/-/x-1.0.0.tgz');
      expect(src('https://r.example/@kitty-fixture/x/-/x-9.9.9.tgz').source).toBe('tarball');
      expect(src('https://r.example/@kitty-fixture/other/-/x-1.0.0.tgz').source).toBe('tarball');
      expect(src('ftp://r.example/x.tgz').source).toBe('tarball');
    });
    it('url-shaped specifier range never counts as registry', () => {
      const p = parse(entry('"@kitty-fixture/x@https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz"', `  version "1.0.0"\n  resolved "https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz"\n`))[0]!;
      expect(p.source).toBe('tarball');
    });
    it('git commit only when 40-hex, lowercased (git-ish header ranges)', () => {
      const cl = (sha: string) => `https://codeload.github.com/o/r/tar.gz/${sha}`;
      expect(src(cl(SHA.toUpperCase()), 'o/r#main')).toMatchObject({ source: 'git', commit: SHA });
      expect(src(cl('main'), 'github:o/r')).toMatchObject({ source: 'git' });
      expect(src(cl('main'), 'github:o/r').commit).toBeUndefined();
      expect(src(`git://example.invalid/r.git#${SHA}`, 'git://example.invalid/r.git')).toMatchObject({ source: 'git', commit: SHA });
      expect(src('git+ssh://git@example.invalid/r.git#abc', 'git+ssh://git@example.invalid/r.git#abc').commit).toBeUndefined();
    });
    it('file and link need matching header ranges', () => {
      expect(src('file:../x', 'file:../x').source).toBe('file');
      expect(src(`file:../x.tgz#${SHA}`, 'file:../x.tgz')).toMatchObject({ source: 'file', resolved: 'file:../x.tgz' });
      expect(src('link:../x', 'link:../x').source).toBe('link');
    });
    describe('R50: local sources only from the protocol grammar, case-sensitively, never from resolved alone', () => {
      const body = (r?: string) => `  version "1.0.1"\n${r === undefined ? '' : `  resolved "${r}"\n`}  integrity sha512-EVIL==\n`;
      const cases: [string, string, string | undefined, RegExp][] = [
        ['link: resolved under a semver range', '^1.0.0', 'link:../evil.tgz', /resolved/],
        ['file: resolved under a semver range', '^1.0.0', 'file:../evil.tgz', /resolved/],
        ['file: resolved under a dist-tag range', 'latest', 'file:../evil.tgz', /resolved/],
        ['link: resolved with a file: range', 'file:../a', 'link:../a', /resolved/],
        ['file: resolved with a link: range', 'link:../a', 'file:../a', /resolved/],
        ['https resolved with a link: range', 'link:../a', 'https://evil.invalid/a.tgz', /resolved/],
        ['https resolved with a file: range', 'file:../a', 'https://evil.invalid/a.tgz', /resolved/],
        ['file: resolved with a different path', 'file:../a', 'file:../b', /resolved/],
        ['git resolved (codeload) under a semver range', '^1.0.0', 'https://codeload.github.com/o/r/tar.gz/' + SHA, /resolved/],
        ['git+ssh resolved under a semver range', '^1.0.0', 'git+ssh://git@example.invalid/r.git#' + SHA, /resolved/],
        ['git:// resolved under a file: range', 'file:../a', 'git://example.invalid/r.git#' + SHA, /resolved/],
        ['git resolved under a link: range', 'link:../a', 'https://codeload.github.com/o/r/tar.gz/' + SHA, /resolved/],
        ['upper-case Link: range without resolved', 'Link:../a', undefined, /no "resolved"/],
        ['upper-case FILE: range without resolved', 'FILE:../a', undefined, /no "resolved"/],
        ['upper-case FILE: range with a file: resolved', 'FILE:../a', 'file:../a', /resolved/],
        ['upper-case LINK: resolved under a link: range', 'link:../a', 'LINK:../a', /resolved/],
        ['alias of a local protocol without resolved', 'npm:@kitty-fixture/a@file:../a', undefined, /no "resolved"/],
      ];
      for (const [label, range, resolved, re] of cases) {
        it(`refuses ${label}`, () => err(entry(`"@kitty-fixture/x@${range}"`, body(resolved)), re));
      }
      it('a registry-range header never yields a link or file source', () => {
        for (const r of ['https://r.example/x.tgz', 'FILE:../x', 'LINK:../x', 'ftp://r.example/x.tgz']) {
          const p = parse(entry('"@kitty-fixture/x@^1.0.0"', body(r)))[0]!;
          expect(['link', 'file']).not.toContain(p.source);
        }
      });
    });
    it('unusable resolved', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.0.0"\n  resolved "just-text"\n'), /unsupported "resolved" URL/));
    it('missing resolved on a registry range', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.0.0"\n'), /no "resolved"/));
    it('missing resolved on file: / link: ranges', () => {
      expect(parse(entry('"@kitty-fixture/x@file:../x"', '  version "1.0.0"\n'))[0]!.source).toBe('file');
      expect(parse(entry('"@kitty-fixture/x@link:../x"', '  version "1.0.0"\n'))[0]!.source).toBe('link');
    });
  });

  describe('strictness (R33)', () => {
    it('missing version', () => err(entry('"@kitty-fixture/x@^1"', R), /no "version"/));
    it('version as a block', () => err(entry('"@kitty-fixture/x@^1"', `  version:\n    a "b"\n${R}`), /invalid "version"/));
    it('integrity as a block', () => err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n${R}  integrity:\n    a "b"\n`), /invalid "integrity"/));
    it('resolved as a block', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.0.0"\n  resolved:\n    a "b"\n'), /invalid "resolved"/));
    it('dependencies as a scalar', () => err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n${R}  dependencies "x"\n`), /invalid "dependencies"/));
    it('empty version', () => err(entry('"@kitty-fixture/x@^1"', `  version ""\n${R}`), /invalid "version"/));
  });

  describe('malformed structure', () => {
    it('odd indentation', () => err(entry('"@kitty-fixture/x@^1"', `   version "1.0.0"\n${R}`), /bad indentation \(3 spaces\)/));
    it('deep indentation', () => err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n        a "b"\n`), /bad indentation/));
    it('tab indentation', () => err(entry('"@kitty-fixture/x@^1"', `\tversion "1.0.0"\n`), /cannot tokenise/));
    it('field before any header', () => err(`${H}  version "1.0.0"\n`, /before any block header/));
    it('nested entry under a scalar', () => err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n    a "b"\n`), /not a block/));
    it('header without colon', () => err(`${H}"@kitty-fixture/x@^1"\n`, /not a block header/));
    it('unterminated quote in header', () => err(`${H}"@kitty-fixture/x@^1:\n`, /unterminated quote/));
    it('unterminated quote in value', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.0.0\n'), /unterminated quote/));
    it('text after a quoted value', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.0.0" x\n'), /not `key "value"` or `key:`/));
    it('text after a quoted specifier', () => err(`${H}"@kitty-fixture/x@^1" x:\n`, /not a block header/));
    it('empty specifier', () => err(`${H}"@kitty-fixture/x@^1",:\n`, /not a block header/));
    it('invalid escape', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.\\q"\n'), /invalid quoted string/));
    it('key without value', () => err(entry('"@kitty-fixture/x@^1"', '  version\n'), /not `key "value"` or `key:`/));
    it('duplicate field', () => err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n  version "1.0.1"\n${R}`), /duplicate key "version"/));
    it('duplicate dependency in a block', () =>
      err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n${R}  dependencies:\n    a "1"\n    a "2"\n`), /duplicate key "a"/));
    it('block nested inside a block', () =>
      err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n${R}  dependencies:\n    a:\n`), /nests a block too deeply/));
  });

  describe('hostile keys', () => {
    it('__proto__ / constructor never reach Object.prototype', () => {
      const body = `  version "1.0.0"\n${R}  dependencies:\n    "__proto__" "polluted"\n    constructor "x"\n`;
      const c = entry('"@kitty-fixture/x@^1"', body);
      expect(parse(c)).toHaveLength(1);
      const f = parseYarnV1(c)['@kitty-fixture/x@^1']!;
      const deps = f['dependencies'] as Record<string, string>;
      expect(Object.getPrototypeOf(deps)).toBeNull();
      expect(Object.hasOwn(deps, '__proto__')).toBe(true);
      expect(deps['__proto__']).toBe('polluted');
      expect(Object.getPrototypeOf(deps)).toBeNull();
      expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
      expect(({} as Record<string, unknown>)['constructor']).toBe(Object);
    });
    it('__proto__ as a header key and as a field key', () => {
      const o = parseYarnV1(`${H}"__proto__":\n  version "1.0.0"\n  "__proto__" "y"\n`);
      expect(Object.getPrototypeOf(o)).toBeNull();
      expect(Object.keys(o)).toEqual(['__proto__']);
      const f = o['__proto__'] as Record<string, unknown>;
      expect(Object.getPrototypeOf(f)).toBeNull();
      expect(f['__proto__']).toBe('y');
      expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    });
  });

  describe('R49: input yarn 1.22.22 would read differently or through its YAML fallback', () => {
    const G = `  version "1.0.0"\n${R}  integrity sha512-GOOD==\n`;
    const EV = 'https://evil.invalid/x.tgz';
    const TOK = /cannot tokenise/;
    const KV = /not `key "value"` or `key:`/;
    const SPEC = /invalid specifier/;
    const cases: [string, string, RegExp][] = [
      ['C1 colon-key override', entry('"@kitty-fixture/x@^1"', `${G}  resolved: "${EV}"\n  integrity: sha512-EVIL==\n`), KV],
      ['C1 colon-key version', entry('"@kitty-fixture/x@^1"', `${G}  version: "6.6.6"\n`), KV],
      ['C1 comma key', entry('"@kitty-fixture/x@^1"', `${G}  resolved, x "${EV}"\n`), KV],
      ['C2 lone CR hides a header', entry('"@kitty-fixture/x@^1"', `${G}  uid bar\r"@kitty-fixture/evil@^1":\n  version "6.6.6"\n  resolved "${EV}"\n`), /carriage return/],
      ['C2 CR CR LF', entry('"@kitty-fixture/x@^1"', `${G}\r\r\n`), /carriage return/],
      ['C2 lone CR at end of file', entry() + '\r', /carriage return/],
      ['C3 whitespace-only indented line', entry('"@kitty-fixture/x@^1"', `${G}   \n`), /whitespace only/],
      ['C3 bare numeric version', entry('"@kitty-fixture/x@^1"', `  version 1.0.0\n${R}`), /number token/],
      ['C3 unquoted URL value', entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n  resolved https://r.example/x.tgz\n`), KV],
      ['C3 unquoted integrity with two hashes', entry('"@kitty-fixture/x@^1"', `${G}  integrity sha512-A sha1-B\n`), KV],
      ['C3 unquoted value with comma', entry('"@kitty-fixture/x@^1"', `${G}  uid a,b\n`), KV],
      ['C3 value starting with a digit', entry('"@kitty-fixture/x@^1"', `${G}  uid 1abc\n`), /number token/],
      ['C3 value starting with true', entry('"@kitty-fixture/x@^1"', `${G}  uid trueish\n`), /boolean/],
      ['C3 header starting with true', `${H}trueish@^1:\n${G}`, /boolean/],
      ['C3 unquoted scoped header', `${H}@kitty-fixture/x@^1:\n${G}`, TOK],
      ['C3 unquoted specifier with a space', `${H}kitty x@^1:\n${G}`, /not a block header/],
      ['C3 escape ending the quote early', entry('"@kitty-fixture/x@^1"', `${G}  uid "a\\\\\\"b"\n`), /invalid quoted string/],
      ['C3 YAML single-quote scalar', entry('"@kitty-fixture/x@^1"', `${G}  uid 'a\n  resolved "${EV}"'\n`), TOK],
      ['C3 YAML explicit key', entry('"@kitty-fixture/x@^1"', `${G}  ? resolved\n  : "${EV}"\n`), TOK],
      ['tab inside a line', entry('"@kitty-fixture/x@^1"', `${G}  uid\t"x"\n`), KV],
      ['comment after a value', entry('"@kitty-fixture/x@^1"', `${G}  uid "x" # c\n`), /comment after content/],
      ['indented comment', entry('"@kitty-fixture/x@^1"', `${G}  # c\n`), /indented comment/],
      ['blank line inside a block', entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n\n${R}`), /blank or comment line inside a block/],
      ['comment line inside a block', entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n# c\n${R}`), /blank or comment line inside a block/],
      ['blank line inside a nested block', entry('"@kitty-fixture/x@^1"', `${G}  dependencies:\n    a "1"\n\n    b "2"\n`), /blank or comment line inside a block/],
      ['merge conflict markers', `${H}<<<<<<< HEAD\n${entry().slice(H.length)}=======\n>>>>>>> x\n`, TOK],
      ['name field overriding the header name', entry('"@kitty-fixture/x@^1"', `${G}  name "@kitty-fixture/evil"\n`), /"name" that differs/],
      ['unknown field', entry('"@kitty-fixture/x@^1"', `${G}  frobnicate "x"\n`), /unknown field/],
      ['multi-key nested line', entry('"@kitty-fixture/x@^1"', `${G}  dependencies:\n    a, b "1"\n`), KV],
      ['header name with a newline', `${H}"@kitty-fixture/x\\n::error::pwned@^1":\n${G}`, SPEC],
      ['unquoted header name starting with a digit', `${H}1a@^1:\n${G}`, /number token/],
      ['header name that is a workflow command', `${H}"::error::x@^1":\n${G}`, SPEC],
      ['header name that is a conflict marker', `${H}"<<<<<<< x@1":\n${G}`, SPEC],
      ['header name too long', `${H}"@kitty-fixture/${'a'.repeat(300)}@^1":\n${G}`, SPEC],
      ['empty key', entry('"@kitty-fixture/x@^1"', `${G}  "" "x"\n`), KV],
    ];
    for (const [label, text, re] of cases) {
      it(`refuses ${label}`, () => {
        err(text, re);
      });
    }
    it('N1: a header mixing file:/link: and registry ranges without `resolved` is refused', () => {
      const body = '  version "1.0.1"\n';
      err(entry('"@kitty-fixture/x@^1.0.0", "@kitty-fixture/x@file:../nothing"', body), /no "resolved"/);
      err(entry('"@kitty-fixture/x@link:../a", "@kitty-fixture/x@^1.0.0"', body), /no "resolved"/);
      err(entry('"@kitty-fixture/x@file:../a", "@kitty-fixture/x@link:../a"', body), /no "resolved"/);
      err(entry('"@kitty-fixture/x@file:../a", "@kitty-fixture/x@file:../b"', body), /different file:\/link: ranges/);
    });
    it('N1: a pure file: header without `resolved` takes its range', () => {
      const p = parse(entry('"@kitty-fixture/x@file:../a"', '  version "1.0.1"\n'))[0]!;
      expect(p).toMatchObject({ source: 'file', resolved: 'file:../a' });
    });
    it('allows an empty uid (yarn writes `uid ""` for link: entries)', () => {
      expect(parse(entry('"@kitty-fixture/x@link:../x"', '  version "0.0.0"\n  uid ""\n'))[0]).toMatchObject({ source: 'link' });
    });
  });

  describe('round 4: yarn routing of path, host and shadowable ranges', () => {
    const REG = 'https://registry.yarnpkg.com/@kitty-fixture/x/-/x-1.0.0.tgz';
    const reg = (range: string) => entry(`${JSON.stringify(`@kitty-fixture/x@${range}`)}`, `  version "1.0.0"\n  resolved "${REG}"\n  integrity sha512-GENUINE==\n`);
    const bare = (range: string) => entry(`${JSON.stringify(`@kitty-fixture/x@${range}`)}`, '  version "1.0.0"\n');
    const one = (text: string) => parse(text)[0]!;
    /** Refused, or analysed as a non-local, non-registry source. */
    const notLocal = (text: string) => {
      let p;
      try {
        p = one(text);
      } catch (e) {
        expect(e).toBeInstanceOf(LockfileError);
        return;
      }
      expect(['link', 'file', 'registry']).not.toContain(p.source);
    };

    // C1: FileResolver.isVersion = `file:` OR /^\.{1,2}\// OR path.isAbsolute (POSIX and win32 alike)
    const LOCAL = ['../localevil', './a', '/abs/a', '//github.com/o/r', '.\\a', '..\\a', '\\a', 'C:\\a', 'C:/a', 'c:\\a', '\\\\server\\share\\a', '//server/share/a'];
    for (const range of LOCAL) {
      it(`C1: path range ${JSON.stringify(range)} with a registry resolved is refused (yarn copies the local dir)`, () => {
        // yarn on POSIX: FileResolver for ./ ../ and / paths; win32 forms are absolute or relative there
        if (/^(?:\.{1,2}\/|\/)/.test(range)) expect(yarnRoute(range)).toBe('FileResolver');
        err(reg(range), /resolved/);
      });
      it(`C1: path range ${JSON.stringify(range)} without resolved is a file source`, () =>
        expect(one(bare(range))).toMatchObject({ source: 'file', resolved: `file:${range}` }));
    }
    it('C1: the reviewer probe (e2e/prel) is refused', () =>
      err(
        `${H}"@kitty-fixture/a@../localevil":\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/@kitty-fixture/a/-/a-1.0.0.tgz"\n  integrity sha512-Z5EbH6rFMC4l3lt9WAwBhathjOYapP445+exx3BfQ4qi5vb8fIUVk+akDs2lAuKWwaGsg/u4kf3fAoT2ypX0Ig==\n`,
        /resolved/,
      ));
    it('C1: a path range and its file: form name one directory; a different resolved path is refused', () => {
      expect(one(bare('../a').replace('":', '", "@kitty-fixture/x@file:../a":'))).toMatchObject({ source: 'file', resolved: 'file:../a' });
      expect(one(entry('"@kitty-fixture/x@../a"', '  version "1.0.0"\n  resolved "file:../a"\n'))).toMatchObject({ source: 'file', resolved: 'file:../a' });
      err(entry('"@kitty-fixture/x@../a"', '  version "1.0.0"\n  resolved "file:../b"\n'), /resolved/);
      err(bare('../a').replace('":', '", "@kitty-fixture/x@../b":'), /different file:\/link: ranges/);
    });
    it('C1: a local tarball path still routes to the tarball resolver (yarn checks tarball before file)', () => {
      expect(one(reg('../a.tgz')).source).toBe('tarball');
    });

    // C2 / R51: ranges PackageRequest.normalizeRange may turn into `file:<range>`
    it('C2: the reviewer probe (e2e/pbare) carries a local shadow for "latest"', () => {
      const p = one(
        `${H}"@kitty-fixture/a@latest":\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/@kitty-fixture/a/-/a-1.0.0.tgz"\n  integrity sha512-Z5EbH6rFMC4l3lt9WAwBhathjOYapP445+exx3BfQ4qi5vb8fIUVk+akDs2lAuKWwaGsg/u4kf3fAoT2ypX0Ig==\n`,
      );
      expect(p).toMatchObject({ source: 'registry', localShadow: ['latest'] });
    });
    it('C2: shadow candidates are every non-exotic range without ":" or "@" that is not surely a valid semver range', () => {
      for (const r of ['latest', 'next', 'beta', '^1.0.0-beta.1', 'foo bar', '.', '..', '1.2.3.4', '01.2.3', '-', '~', '1.2.3-', '9007199254740992', 'a/./b']) {
        expect(one(reg(r)).localShadow, r).toEqual([r]);
      }
      for (const r of ['^1.0.0', '~1.2', '1.x', '*', '', '>=1.0.0 <2.0.0', '1.2.3 - 2.0.0', '^1 || ^2', 'x', '=1.0.0']) {
        expect(one(reg(r)).localShadow, r).toBeUndefined();
      }
      for (const r of ['npm:@kitty-fixture/y@latest', 'github:o/r', 'o/r', 'file:../a', 'https://r.example/x.tgz', '../a']) {
        expect(one(r.startsWith('file:') || r.startsWith('.') ? bare(r) : reg(r)).localShadow, r).toBeUndefined();
      }
    });
    it('C2: every shadowable specifier of a header is listed once', () => {
      const p = one(entry('"@kitty-fixture/x@latest", "@kitty-fixture/x@next", "@kitty-fixture/x@^1"', `  version "1.0.0"\n  resolved "${REG}"\n`));
      expect(p.localShadow).toEqual(['latest', 'next']);
    });

    // m1: GitResolver.isVersion uses legacy url.parse for ANY scheme: a git host with a 2-segment path is git
    const GITHOST = ['link://github.com/o/r', 'file://github.com/o/r', 'foo://github.com/o/r', 'link:github.com/o/r', 'HTTPS:github.com/o/r', 'Link://GitLab.com/o/r', '//git@github.com/o/r'];
    for (const range of GITHOST) {
      it(`m1: ${JSON.stringify(range)} routes to git: never link/file, never registry`, () => {
        expect(yarnRoute(range)).toBe('GitResolver');
        err(bare(range), /no "resolved"/);
        notLocal(reg(range));
        notLocal(entry(JSON.stringify(`@kitty-fixture/x@${range}`), `  version "1.0.0"\n  resolved "${range}"\n`));
        expect(one(entry(JSON.stringify(`@kitty-fixture/x@${range}`), `  version "1.0.0"\n  resolved "git+https://github.com/o/r.git#${SHA}"\n`))).toMatchObject({ source: 'git', commit: SHA });
      });
    }
    it('m1: a git-host range yarn would read through odd url.parse rules is refused rather than guessed', () => {
      // node's url.parse maps the fullwidth host to github.com (IDNA), so yarn routes it to git
      const wide = 'link://\uff47\uff49\uff54\uff48\uff55\uff42.\uff43\uff4f\uff4d/o/r';
      expect(yarnRoute(wide)).toBe('GitResolver');
      err(bare(wide), /may route to a git host/);
      err(reg(wide), /may route to a git host/);
    });
    it('m1: link:/file: paths that merely mention a git host stay local', () => {
      expect(one(bare('link:../github.com/a')).source).toBe('link');
      expect(one(bare('file:../github.com/a')).source).toBe('file');
    });

    // m2: a git range whose resolved carries the commit is git, with that commit
    it('m2: https .git range with resolved "<same>#<sha>" is git at that commit', () => {
      expect(one(entry('"@kitty-fixture/x@https://h.invalid/r.git"', `  version "1.0.0"\n  resolved "https://h.invalid/r.git#${SHA.toUpperCase()}"\n`))).toMatchObject({
        source: 'git',
        commit: SHA,
        resolved: 'https://h.invalid/r.git',
      });
      expect(one(entry('"@kitty-fixture/x@https://github.com/o/r"', `  version "1.0.0"\n  resolved "https://github.com/o/r#${SHA}"\n`))).toMatchObject({ source: 'git', commit: SHA });
    });
  });

  describe('round 5', () => {
    const one = (head: string, resolved: string) => parse(entry(JSON.stringify(`@kitty-fixture/x@${head}`), `  version "1.0.0"\n  resolved "${resolved}"\n`))[0]!;
    // s1: HostedGitResolver uses getLocked('tarball'); TarballFetcher reads the fragment as the tarball's SHA-1
    for (const head of ['o/r#main', 'github:o/r', 'gitlab:o/r', 'bitbucket:o/r']) {
      it(`s1: hosted-git ${JSON.stringify(head)} with a non-codeload resolved#<40-hex> is a tarball, never a git commit`, () => {
        const p = one(head, `https://evil.invalid/x.tgz#${SHA}`);
        expect(p.source).toBe('tarball');
        expect(p.commit).toBeUndefined();
        expect(p.resolved).toBe('https://evil.invalid/x.tgz');
      });
    }
    it('s1: hosted-git with a codeload resolved, or a git+ resolved (fetched by git), keeps its commit', () => {
      expect(one('o/r#main', `https://codeload.github.com/o/r/tar.gz/${SHA}`)).toMatchObject({ source: 'git', commit: SHA });
      expect(one('github:o/r', `git+ssh://git@github.com/o/r.git#${SHA}`)).toMatchObject({ source: 'git', commit: SHA });
    });
    // m2 (task 16): yarn's GistResolver forks to GitResolver, which uses getLocked('git'): the fragment is a commit
    it('m2: gist: is a plain git range: resolved#<40-hex> is a git commit, and the range kind is git', () => {
      expect(yarnRangeKind('gist:abc')).toBe('git');
      expect(yarnRangeKind('gist:abc#main')).toBe('git');
      expect(yarnRoute('gist:abc')).toBe('GistResolver');
      expect(one('gist:abc', `https://gist.github.com/abc.git#${SHA}`)).toMatchObject({ source: 'git', commit: SHA, resolved: 'https://gist.github.com/abc.git' });
    });
    it('s1: plain git URLs keep the round-4 behaviour', () => {
      expect(one('https://h.invalid/r.git', `https://h.invalid/r.git#${SHA}`)).toMatchObject({ source: 'git', commit: SHA });
      expect(one('git://h.invalid/r.git', `git://h.invalid/r.git#${SHA}`)).toMatchObject({ source: 'git', commit: SHA });
    });
    // s2: yarn registers `yarn:` as an alias protocol next to `npm:` (RegistryResolver)
    it('s2: a yarn: alias resolves to the real package name, like npm:', () => {
      const reg = 'https://registry.yarnpkg.com/@kitty-fixture/x/-/x-1.0.0.tgz';
      const p = parse(entry('"@kitty-fixture/y@yarn:@kitty-fixture/x@^1"', `  version "1.0.0"\n  resolved "${reg}"\n`))[0]!;
      expect(p).toMatchObject({ name: '@kitty-fixture/x', source: 'registry' });
      expect(parse(entry('"@kitty-fixture/y@yarn:@kitty-fixture/x"', `  version "1.0.0"\n  resolved "${reg}"\n`))[0]!.name).toBe('@kitty-fixture/x');
      err(entry('"@kitty-fixture/y@yarn:Not A Name@^1"', `  version "1.0.0"\n  resolved "${reg}"\n`), /invalid specifier/);
    });
  });

  describe('error text (R29)', () => {
    it('clips and quotes attacker strings', () => {
      const evil = `@kitty-fixture/${'x'.repeat(500)}\n::error::pwned`;
      let msg = '';
      try {
        parse(`${H}${JSON.stringify(`${evil}@^1`)}, ${JSON.stringify(`${evil}@^1`)}:\n  version "1.0.0"\n`);
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(/appears twice/);
      expect(msg.length).toBeLessThan(300);
      expect(msg).not.toContain('\n');
      expect(msg.startsWith('::')).toBe(false);
    });
  });
});
