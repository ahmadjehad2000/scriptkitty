import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { npmAdapter } from '../../src/lockfiles/npm.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { parseAllowScripts } from '../../src/approvals/npm.js';
import { readApprovals } from '../../src/approvals/index.js';
import { lineOf } from '../../src/util/lines.js';

const dir = new URL('../fixtures/npm/adapter/', import.meta.url);
const lock = readFileSync(new URL('package-lock.json', dir), 'utf8');
const pj = readFileSync(new URL('package.json', dir), 'utf8');

const proj = (c: string) =>
  npmAdapter
    .parse(c, 'package-lock.json')
    .map(({ name, version, source, resolved, commit, hasInstallScript }) => ({
      name, version, source, resolved, commit, hasInstallScript,
    }))
    .sort((a, b) => (a.name + a.version).localeCompare(b.name + b.version));

describe('npm adapter', () => {
  it('parses all source kinds', () => {
    const got = proj(lock);
    expect(got).toEqual([
      { name: '@kitty-fixture/a', version: '1.0.0', source: 'registry', resolved: 'https://registry.npmjs.org/@kitty-fixture/a/-/a-1.0.0.tgz', commit: undefined, hasInstallScript: true },
      { name: '@kitty-fixture/a', version: '2.0.0', source: 'registry', resolved: 'https://registry.npmjs.org/@kitty-fixture/a/-/a-2.0.0.tgz', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/b', version: '1.0.0', source: 'registry', resolved: 'https://registry.npmjs.org/@kitty-fixture/b/-/b-1.0.0.tgz', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/bundled', version: '1.0.0', source: 'registry', resolved: undefined, commit: undefined, hasInstallScript: true },
      { name: '@kitty-fixture/filedep', version: '0.2.0', source: 'file', resolved: 'file:../filedep', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/gitdep', version: '0.1.0', source: 'git', resolved: 'git+ssh://git@github.com/kitty-fixture/gitdep.git#0123456789abcdef0123456789abcdef01234567', commit: '0123456789abcdef0123456789abcdef01234567', hasInstallScript: true },
      { name: '@kitty-fixture/real', version: '1.2.3', source: 'registry', resolved: 'https://registry.npmjs.org/@kitty-fixture/real/-/real-1.2.3.tgz', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/tarballdep', version: '0.3.0', source: 'tarball', resolved: 'https://example.com/dl/tarballdep.tgz', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/ws', version: '', source: 'link', resolved: 'packages/ws', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/ws', version: '1.0.0', source: 'workspace', resolved: undefined, commit: undefined, hasInstallScript: true },
    ]);
  });

  it('records lockfile and 1-based line', () => {
    const p = npmAdapter.parse(lock, 'package-lock.json');
    const nested = p.find((x) => x.version === '2.0.0')!;
    expect(nested.lockfile).toBe('package-lock.json');
    expect(nested.line).toBe(lineOf(lock, '"node_modules/@kitty-fixture/b/node_modules/@kitty-fixture/a"'));
    expect(nested.line).toBeGreaterThan(1);
  });

  it('parses a CRLF copy identically', () => {
    expect(proj(lock.replace(/\n/g, '\r\n'))).toEqual(proj(lock));
  });

  it('rejects lockfileVersion 1', () => {
    expect(() => npmAdapter.parse('{"lockfileVersion":1,"dependencies":{}}', 'package-lock.json')).toThrow(/regenerate with npm >=7/);
  });

  it('names a malformed entry, quoted', () => {
    const bad = '{"lockfileVersion":3,"packages":{"node_modules/x\\"y":{}}}';
    expect(() => npmAdapter.parse(bad, 'package-lock.json')).toThrow(LockfileError);
    expect(() => npmAdapter.parse(bad, 'package-lock.json')).toThrow(/"node_modules\/x\\"y"/);
    expect(() => npmAdapter.parse('{"lockfileVersion":3,"packages":{"node_modules/x":5}}', 'p')).toThrow(LockfileError);
  });
});

describe('npm approvals', () => {
  it('accepts name and name@version keys, ignores false', () => {
    expect(parseAllowScripts(pj)).toEqual([
      { name: '@kitty-fixture/a', pm: 'npm', via: 'package.json#allowScripts' },
      { name: '@kitty-fixture/b', pm: 'npm', via: 'package.json#allowScripts' },
    ]);
  });
  it('false wins over a true for the same name', () => {
    expect(parseAllowScripts('{"allowScripts":{"x":true,"x@1.0.0":false}}')).toEqual([]);
  });
  it('handles range keys and missing field', () => {
    expect(parseAllowScripts('{"allowScripts":{"x@1 || 2":true}}').map((a) => a.name)).toEqual(['x']);
    expect(parseAllowScripts('{}')).toEqual([]);
  });
  it('readApprovals dispatches by pm', async () => {
    const read = async (p: string) => (p === 'package.json' ? pj : undefined);
    expect(await readApprovals(['npm'], read)).toHaveLength(2);
    expect(await readApprovals(['bun'], read)).toEqual([]);
  });
});
