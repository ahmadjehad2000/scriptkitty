import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseYarnV1, yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';
import { LockfileError } from '../../src/lockfiles/types.js';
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
      { n: '@kitty-fixture/filedep', v: '1.0.0', s: 'file', r: 'file:../local/filedep', c: undefined, i: false, h: 'unknown' },
      { n: '@kitty-fixture/gitdep', v: '0.1.0', s: 'git', r: 'https://codeload.github.com/kitty-fixture/gitdep/tar.gz/0123456789ABCDEF0123456789abcdef01234567', c: SHA, i: false, h: 'unknown' },
      { n: '@kitty-fixture/gitssh', v: '0.2.0', s: 'git', r: 'git+ssh://git@github.com/kitty-fixture/gitssh.git', c: SHA2, i: false, h: 'unknown' },
      { n: '@kitty-fixture/gitmutable', v: '0.3.0', s: 'git', r: 'git+https://github.com/kitty-fixture/gitmutable.git#main', c: undefined, i: false, h: 'unknown' },
      { n: '@kitty-fixture/linkdep', v: '1.0.0', s: 'link', r: 'link:../linked', c: undefined, i: false, h: 'unknown' },
      { n: '@kitty-fixture/real', v: '3.0.1', s: 'registry', r: 'https://registry.yarnpkg.com/@kitty-fixture/real/-/real-3.0.1.tgz', c: undefined, i: true, h: 'unknown' },
      { n: '@kitty-fixture/plain', v: '1.4.0', s: 'registry', r: 'https://registry.yarnpkg.com/@kitty-fixture/plain/-/plain-1.4.0.tgz', c: undefined, i: true, h: 'unknown' },
    ]);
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

  it('accepts bare values, CRLF and unquoted headers', () => {
    const c = `# yarn lockfile v1\r\n\r\n@kitty-fixture/x@^1:\r\n  version 1.0.0\r\n${R.replace('\n', '\r\n')}`;
    expect(parse(c)).toMatchObject([{ name: '@kitty-fixture/x', version: '1.0.0', source: 'registry' }]);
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
    const src = (resolved: string, version = '1.0.0') =>
      parse(entry('"@kitty-fixture/x@^1"', `  version "${version}"\n  resolved "${resolved}"\n`))[0]!;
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
    it('git commit only when 40-hex, lowercased', () => {
      expect(src(`https://codeload.github.com/o/r/tar.gz/${SHA.toUpperCase()}`)).toMatchObject({ source: 'git', commit: SHA });
      expect(src('https://codeload.github.com/o/r/tar.gz/main')).toMatchObject({ source: 'git' });
      expect(src('https://codeload.github.com/o/r/tar.gz/main').commit).toBeUndefined();
      expect(src(`git://example.invalid/r.git#${SHA}`)).toMatchObject({ source: 'git', commit: SHA });
      expect(src('git+ssh://git@example.invalid/r.git#abc').commit).toBeUndefined();
    });
    it('file and link', () => {
      expect(src('file:../x').source).toBe('file');
      expect(src('link:../x').source).toBe('link');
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
    it('tab indentation', () => err(entry('"@kitty-fixture/x@^1"', `\tversion "1.0.0"\n`), /tab/));
    it('field before any header', () => err(`${H}  version "1.0.0"\n`, /before any block header/));
    it('nested entry under a scalar', () => err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n    a "b"\n`), /not a block/));
    it('header without colon', () => err(`${H}"@kitty-fixture/x@^1"\n`, /not a block header/));
    it('unterminated quote in header', () => err(`${H}"@kitty-fixture/x@^1:\n`, /unterminated quote/));
    it('unterminated quote in value', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.0.0\n'), /unterminated quote/));
    it('text after a quoted value', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.0.0" x\n'), /text after a quoted value/));
    it('text after a quoted specifier', () => err(`${H}"@kitty-fixture/x@^1" x:\n`, /text after a quoted specifier/));
    it('empty specifier', () => err(`${H}"@kitty-fixture/x@^1",:\n`, /empty specifier/));
    it('invalid escape', () => err(entry('"@kitty-fixture/x@^1"', '  version "1.\\q"\n'), /invalid quoted string/));
    it('key without value', () => err(entry('"@kitty-fixture/x@^1"', '  version\n'), /without a value/));
    it('duplicate field', () => err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n  version "1.0.1"\n${R}`), /duplicate key "version"/));
    it('duplicate dependency in a block', () =>
      err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n${R}  dependencies:\n    a "1"\n    a "2"\n`), /duplicate key "a"/));
    it('block nested inside a block', () =>
      err(entry('"@kitty-fixture/x@^1"', `  version "1.0.0"\n${R}  dependencies:\n    a:\n`), /nests a block too deeply/));
  });

  describe('hostile keys', () => {
    it('__proto__ / constructor never reach Object.prototype', () => {
      const body = `  version "1.0.0"\n${R}  dependencies:\n    __proto__ "polluted"\n    constructor "x"\n  __proto__ "y"\n`;
      const c = entry('"@kitty-fixture/x@^1"', body);
      expect(parse(c)).toHaveLength(1);
      const o = parseYarnV1(c);
      const f = o['@kitty-fixture/x@^1']!;
      expect(Object.getPrototypeOf(f)).toBeNull();
      expect(Object.hasOwn(f, '__proto__')).toBe(true);
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
      expect(({} as { x?: unknown }).x).toBeUndefined();
    });
    it('__proto__ as a specifier name', () => {
      const o = parseYarnV1(`${H}"__proto__@^1":\n  version "1.0.0"\n`);
      expect(Object.getPrototypeOf(o)).toBeNull();
      expect(Object.keys(o)).toEqual(['__proto__@^1']);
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
