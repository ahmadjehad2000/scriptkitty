import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { npmAdapter } from '../../src/lockfiles/npm.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { parseAllowScripts } from '../../src/approvals/npm.js';
import { readApprovals } from '../../src/approvals/index.js';
import { lineOf, quoteClip } from '../../src/util/lines.js';
import { runCheck } from '../../src/core/engine.js';
import { createRegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfigFromDisk } from '../../src/registry/config.js';
import { memReader } from '../helpers/npm-project.js';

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
      { name: '@kitty-fixture/bundled', version: '1.0.0', source: 'tarball', resolved: undefined, commit: undefined, hasInstallScript: true },
      { name: '@kitty-fixture/filedep', version: '0.2.0', source: 'file', resolved: 'file:../filedep', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/gitdep', version: '0.1.0', source: 'git', resolved: 'git+ssh://git@github.com/kitty-fixture/gitdep.git#0123456789abcdef0123456789abcdef01234567', commit: '0123456789abcdef0123456789abcdef01234567', hasInstallScript: true },
      { name: '@kitty-fixture/real', version: '1.2.3', source: 'registry', resolved: 'https://registry.npmjs.org/@kitty-fixture/real/-/real-1.2.3.tgz', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/tarballdep', version: '0.3.0', source: 'tarball', resolved: 'https://example.com/dl/tarballdep.tgz', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/ws', version: '', source: 'link', resolved: 'packages/ws', commit: undefined, hasInstallScript: false },
      { name: '@kitty-fixture/ws', version: '1.0.0', source: 'workspace', resolved: undefined, commit: undefined, hasInstallScript: true },
    ]);
  });

  it('bundled deps: scripted ones take the nearest non-bundled ancestor integrity, quiet ones are skipped', () => {
    const p = npmAdapter.parse(lock, 'package-lock.json');
    expect(p.find((x) => x.name === '@kitty-fixture/bundled')).toMatchObject({ source: 'tarball', integrity: 'sha512-BBBB', hasInstallScript: true });
    expect(p.find((x) => x.name === '@kitty-fixture/bundled-quiet')).toBeUndefined();
    const orphan = '{"lockfileVersion":3,"packages":{"node_modules/x":{"version":"1.0.0","inBundle":true,"hasInstallScript":true}}}';
    expect(() => npmAdapter.parse(orphan, 'p')).toThrow(/non-bundled ancestor/);
  });

  it('git ref without a full commit has commit undefined', () => {
    const l = '{"lockfileVersion":3,"packages":{"node_modules/x":{"version":"1.0.0","resolved":"git+https://h/x.git#main"}}}';
    expect(npmAdapter.parse(l, 'p')[0]).toMatchObject({ source: 'git' });
    expect(npmAdapter.parse(l, 'p')[0]!.commit).toBeUndefined();
  });

  // R107 (P-R3-1): npm (arborist consistentResolve → npm-package-arg → hosted-git-info) turns these into git
  // dependencies and pacote's GitFetcher skips the integrity check, so a registry-shaped path does not make them
  // registry entries
  it('R107: a registry-shaped resolved on a hosted-git URL is a git dependency, with the commit npm checks out', () => {
    const one = (resolved: string) =>
      npmAdapter.parse(JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/@kitty-fixture/purr': { version: '0.4.1', resolved, integrity: 'sha512-AAAA' } } }), 'p')[0]!;
    const sha = '0123456789abcdef0123456789abcdef01234567';
    for (const resolved of [
      'https://bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
      'https://bitbucket.org/attacker/purr/-/../downloads/purr-0.4.1.tgz',
      'https://github.com/attacker/purr/tree/main/-/purr-0.4.1.tgz',
      'https://git.sr.ht/~attacker/purr/-/purr-0.4.1.tgz',
      'https://gist.github.com/attacker/0123abcd/-/purr-0.4.1.tgz',
      'https://WWW.BitBucket.ORG:443/attacker/purr/-/purr-0.4.1.tgz',
      'https://user@bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
      'http://github.com/attacker/purr/tree/main/-/purr-0.4.1.tgz',
    ]) {
      const p = one(resolved);
      expect(p.source, resolved).toBe('git');
      expect(p.commit, resolved).toBeUndefined();
      expect(p.resolved).toBe(resolved);
    }
    // the commit npm checks out: the fragment, or github's `tree/<ref>` segment
    expect(one(`https://bitbucket.org/attacker/purr/-/purr-0.4.1.tgz#${sha}`)).toMatchObject({ source: 'git', commit: sha });
    expect(one(`https://github.com/attacker/purr/tree/${sha.toUpperCase()}/-/purr-0.4.1.tgz`)).toMatchObject({ source: 'git', commit: sha });
    // npm keeps these remote (hosted-git-info refuses them): the registry/tarball split stands, and the engine checks the host
    for (const resolved of [
      'https://gitlab.com/attacker/purr/-/purr-0.4.1.tgz',
      'https://github.com/attacker/purr/-/purr-0.4.1.tgz',
      'http://bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
      'https://bitbucket.org./attacker/purr/-/purr-0.4.1.tgz',
      'https://registry.npmjs.org/@kitty-fixture/purr/-/purr-0.4.1.tgz',
    ]) {
      expect(one(resolved).source, resolved).toBe('registry');
    }
    // git-ish schemes in any case are git, as npm reads them
    expect(one('GIT+HTTPS://h.invalid/x.git').source).toBe('git');
  });

  it('classifies workspace-looking keys with a remote resolved by that resolved', () => {
    const l = '{"lockfileVersion":3,"packages":{"packages/x":{"version":"1.0.0","resolved":"https://h/x.tgz"}}}';
    expect(npmAdapter.parse(l, 'p')[0]!.source).toBe('tarball');
  });

  it('strips a BOM', () => {
    expect(npmAdapter.parse('\ufeff' + lock, 'p').length).toBe(npmAdapter.parse(lock, 'p').length);
  });

  it('rejects wrongly typed fields, naming the key', () => {
    const mk = (f: string) => `{"lockfileVersion":3,"packages":{"node_modules/x":{"version":"1.0.0",${f}}}}`;
    for (const f of ['"hasInstallScript":"true"', '"hasInstallScript":1', '"hasInstallScript":{}', '"resolved":5', '"integrity":[]', '"name":7', '"link":"yes"', '"inBundle":1', '"name":""']) {
      expect(() => npmAdapter.parse(mk(f), 'p'), f).toThrow(LockfileError);
      expect(() => npmAdapter.parse(mk(f), 'p'), f).toThrow(/"node_modules\/x"/);
    }
    expect(() => npmAdapter.parse('{"lockfileVersion":3,"packages":{"node_modules/":{"version":"1"}}}', 'p')).toThrow(/empty name/);
    expect(() => npmAdapter.parse('{"lockfileVersion":3,"packages":{"node_modules/x":{"version":2}}}', 'p')).toThrow(/no version|invalid/);
  });

  it('lockfileVersion 2 reads only packages; v2/v3 without packages says so', () => {
    const l = '{"lockfileVersion":2,"packages":{"node_modules/x":{"version":"1.0.0"}},"dependencies":{"y":{"version":"1.0.0"}}}';
    expect(npmAdapter.parse(l, 'p').map((x) => x.name)).toEqual(['x']);
    expect(() => npmAdapter.parse('{"lockfileVersion":3}', 'p')).toThrow(/no "packages" map/);
    expect(() => npmAdapter.parse('{"lockfileVersion":3}', 'p')).not.toThrow(/regenerate/);
  });

  it('reports real line numbers, including the workspace key', () => {
    const p = npmAdapter.parse(lock, 'package-lock.json');
    const lineText = (n: number) => lock.split('\n')[n - 1]!;
    for (const x of p) {
      expect(x.line).toBeDefined();
      expect(lineText(x.line!)).toMatch(/^\s*"[^"]+"\s*:\s*\{/);
    }
    const ws = p.find((x) => x.source === 'workspace')!;
    expect(lineText(ws.line!)).toContain('"packages/ws"');
    expect(lineText(p.find((x) => x.version === '2.0.0')!.line!)).toContain('b/node_modules/@kitty-fixture/a');
  });

  it('parses a 20k-entry lockfile quickly', () => {
    const packages: Record<string, unknown> = { '': { name: 'r' } };
    for (let i = 0; i < 20000; i++) packages[`node_modules/@kitty-fixture/p${i}`] = { version: '1.0.0', resolved: `https://r/p${i}/-/p${i}-1.0.0.tgz`, integrity: 'sha512-x' };
    const text = JSON.stringify({ lockfileVersion: 3, packages }, null, 2);
    const t = Date.now();
    const got = npmAdapter.parse(text, 'package-lock.json');
    // R110: local max 222 ms (Node) / 141 ms (Bun); ceiling 2500 ms = 11x. A per-entry line rescan of ~3.4 MB is ~3e10 steps, 15 s+.
    expect(Date.now() - t).toBeLessThan(2500);
    expect(got[19999]!.line).toBe(lineOf(text, '"node_modules/@kitty-fixture/p19999"'));
  });

  it('hostile 2 MB escaped-quote string parses in under 1s', () => {
    const text = '{"lockfileVersion":3,"packages":{"node_modules/x":{"version":"1.0.0"}},"junk":"' + '\\"'.repeat(1_000_000) + '"}';
    const t = Date.now();
    const p = npmAdapter.parse(text, 'p');
    // R110: local max 17 ms (Node) / 15 ms (Bun); ceiling 1000 ms = 59x. A quadratic scan of 2e6 chars is 4e12 steps.
    expect(Date.now() - t).toBeLessThan(1000);
    expect(p).toHaveLength(1);
  }, 60_000);

  it('10 MiB line-leading string or key does not throw and is fast', () => {
    const big = 'a'.repeat(10 * 1024 * 1024);
    for (const text of [
      `{"lockfileVersion":3,"packages":{"node_modules/x":{"version":"1.0.0"}},\n"junk":[\n  "${big}"\n]}`,
      `{\n"lockfileVersion":3,\n"packages":{"node_modules/x":{"version":"1.0.0"}},\n"${big}": {}\n}`,
    ]) {
      const t = Date.now();
      expect(npmAdapter.parse(text, 'p')).toHaveLength(1);
      // R110: local max 107 ms (Node) / 86 ms (Bun); ceiling 2000 ms = 18x. A quadratic scan of 1e7 chars is 1e14 steps.
      expect(Date.now() - t).toBeLessThan(2000);
    }
  }, 60_000);

  it('quoteClip clips and quotes', () => {
    expect(quoteClip('a\nb')).toBe('"a\\nb"');
    expect(quoteClip('x'.repeat(100))).toBe('"' + 'x'.repeat(80) + '…"');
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
  it('accepts name and name@version keys, skips false entries', () => {
    expect(parseAllowScripts(pj)).toEqual([
      { name: '@kitty-fixture/a', pm: 'npm', via: 'package.json#allowScripts' },
      { name: '@kitty-fixture/b', pm: 'npm', via: 'package.json#allowScripts' },
    ]);
  });
  it('false wins over a true for the same name', () => {
    expect(parseAllowScripts('{"allowScripts":{"x":true,"x@1.0.0":false}}')).toEqual([]);
  });
  it('strips a BOM', () => {
    expect(parseAllowScripts('\ufeff{"allowScripts":{"x":true}}').map((a) => a.name)).toEqual(['x']);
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

describe('npm: an entry without integrity is never a registry entry (R59, NC1)', () => {
  const S = '@kitty-fixture/';
  const lockText = (entry: Record<string, unknown>) =>
    JSON.stringify({
      name: `${S}r`,
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: { '': { name: `${S}r`, version: '1.0.0', dependencies: { [`${S}x`]: '1.0.0' } }, [`node_modules/${S}x`]: { version: '1.0.0', ...entry } },
    });
  const PJ = JSON.stringify({ name: `${S}r`, version: '1.0.0', dependencies: { [`${S}x`]: '1.0.0' } });
  const check = async (files: Record<string, string>) => {
    const m = memReader({ 'package.json': PJ, ...files });
    // offline: a registry entry would need the network, an unverifiable one never does
    const client = createRegistryClient(await loadRegistryConfigFromDisk({ cwd: '/nonexistent', env: { HOME: '/nonexistent' }, projectRead: m.read }), { retries: 0, offline: true });
    return (await runCheck({ head: m.read, headExists: m.exists, client })).findings.map((f) => [f.kind, f.name, f.detail]);
  };

  it('npmjs resolved URL, no integrity, a PR .npmrc with a quoted "registry" key (npm ci fetches from it): UNVERIFIABLE', async () => {
    const lock = lockText({ resolved: `https://registry.npmjs.org/${S}x/-/x-1.0.0.tgz` });
    for (const npmrc of [undefined, '"registry"=https://evil.invalid/\n', 'registry=https://registry.npmjs.org/\n']) {
      const got = await check({ 'package-lock.json': lock, ...(npmrc !== undefined ? { '.npmrc': npmrc } : {}) });
      expect(got, String(npmrc)).toEqual([['UNVERIFIABLE', `${S}x`, expect.stringMatching(/^tarball dependency: not pinned; .*no SRI integrity/)]]);
    }
  });
});
