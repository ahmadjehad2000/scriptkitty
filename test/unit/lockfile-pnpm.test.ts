import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pnpmAdapter } from '../../src/lockfiles/pnpm.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { registeredAdapters } from '../../src/lockfiles/detect.js';
import { parsePnpmApprovals, pnpmApprovals } from '../../src/approvals/pnpm.js';
import { readApprovals } from '../../src/approvals/index.js';
import { yamlSectionKeyLines } from '../../src/util/lines.js';
import { UsageError } from '../../src/core/model.js';

const dir = new URL('../fixtures/pnpm/adapter/', import.meta.url);
const lock = readFileSync(new URL('pnpm-lock.yaml', dir), 'utf8');
const ws = readFileSync(new URL('pnpm-workspace.yaml', dir), 'utf8');
const pj = readFileSync(new URL('package.json', dir), 'utf8');

const SHA = '0123456789abcdef0123456789abcdef01234567';
const parse = (c: string) => pnpmAdapter.parse(c, 'pnpm-lock.yaml');
const mk = (pkgBody: string, version = "'9.0'") =>
  `lockfileVersion: ${version}\npackages:\n  x@1.0.0:\n    resolution: {integrity: sha512-x}\n${pkgBody}\n`;

describe('pnpm adapter', () => {
  it('is registered', () => {
    expect(registeredAdapters()).toContain(pnpmAdapter);
  });

  it('parses all source kinds; peer-suffixed snapshots dedupe to one package', () => {
    const got = parse(lock)
      .map(({ name, version, source, resolved, commit, integrity, hasInstallScript }) => ({
        name, version, source, resolved, commit, hasInstallScript, hasIntegrity: integrity !== undefined,
      }))
      .sort((a, b) => (a.name + a.version + a.source).localeCompare(b.name + b.version + b.source));
    expect(got).toEqual([
      { name: '@kitty-fixture/a', version: '1.0.0', source: 'registry', resolved: 'http://127.0.0.1:36135/-/a-1.0.0.tgz', commit: undefined, hasInstallScript: true, hasIntegrity: true },
      { name: '@kitty-fixture/a', version: '1.0.0', source: 'tarball', resolved: 'http://127.0.0.1:36135/-/a-1.0.0.tgz', commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
      { name: '@kitty-fixture/b', version: '1.0.0', source: 'registry', resolved: 'http://127.0.0.1:36135/-/b-1.0.0.tgz', commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
      { name: '@kitty-fixture/c', version: '1.0.0', source: 'registry', resolved: undefined, commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
      { name: '@kitty-fixture/d', version: '1.0.0', source: 'registry', resolved: undefined, commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
      { name: '@kitty-fixture/filedep', version: 'file:local/filedep', source: 'file', resolved: 'local/filedep', commit: undefined, hasInstallScript: 'unknown', hasIntegrity: false },
      { name: '@kitty-fixture/gitdep', version: '0.1.0', source: 'git', resolved: 'https://codeload.github.com/kitty-fixture/gitdep/tar.gz/0123456789ABCDEF0123456789abcdef01234567', commit: SHA, hasInstallScript: 'unknown', hasIntegrity: false },
      { name: '@kitty-fixture/gitdep2', version: '0.2.0', source: 'git', resolved: 'https://github.com/kitty-fixture/gitdep2.git', commit: SHA, hasInstallScript: 'unknown', hasIntegrity: false },
      { name: '@kitty-fixture/linkdep', version: '', source: 'link', resolved: 'local/linkdep', commit: undefined, hasInstallScript: false, hasIntegrity: false },
      { name: 'plain', version: '2.0.0', source: 'registry', resolved: undefined, commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
    ]);
  });

  it('never reports false for a missing requiresBuild', () => {
    for (const p of parse(lock)) if (p.source !== 'link') expect(p.hasInstallScript).not.toBe(false);
  });

  it('requiresBuild true in snapshots also counts; non-boolean is an error', () => {
    const l = `lockfileVersion: '9.0'\npackages:\n  x@1.0.0:\n    resolution: {integrity: sha512-x}\nsnapshots:\n  x@1.0.0(y@1.0.0):\n    requiresBuild: true\n  y@1.0.0: {}\n`;
    expect(() => parse(l)).toThrow(/y@1\.0\.0/); // snapshot without packages entry
    const l2 = l.replace('  y@1.0.0: {}\n', '');
    expect(parse(l2)[0]!.hasInstallScript).toBe(true);
    for (const v of ['"true"', '1', '[]', '{}', 'null']) {
      expect(() => parse(mk(`    requiresBuild: ${v}`)), v).toThrow(LockfileError);
      expect(() => parse(mk(`    requiresBuild: ${v}`)), v).toThrow(/"x@1\.0\.0"/);
    }
  });

  it('rejects wrongly typed fields, naming the key', () => {
    const bad = [
      '    version: 1',
      '    version: ""',
      '    resolution: 5',
      '    resolution: {integrity: 5}',
      '    resolution: {integrity: sha512-x, tarball: []}',
      '    resolution: {type: 7}',
    ];
    for (const b of bad) {
      const text = `lockfileVersion: '9.0'\npackages:\n  x@1.0.0:\n    resolution: {integrity: sha512-x}\n${b}\n`.replace(
        /(    resolution: \{integrity: sha512-x\}\n)(    resolution:)/,
        '$2',
      );
      expect(() => parse(text), b).toThrow(LockfileError);
      expect(() => parse(text), b).toThrow(/"x@1\.0\.0"/);
    }
    expect(() => parse("lockfileVersion: '9.0'\npackages:\n  x@1.0.0: 5\n")).toThrow(/"x@1\.0\.0"/);
    expect(() => parse("lockfileVersion: '9.0'\npackages: []\n")).toThrow(/"packages"/);
    expect(() => parse("lockfileVersion: '9.0'\nsnapshots: 3\n")).toThrow(/"snapshots"/);
    expect(() => parse("lockfileVersion: '9.0'\nimporters: 3\n")).toThrow(/"importers"/);
    expect(() => parse("lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      a:\n        version: 5\n")).toThrow(/"a"/);
  });

  it('rejects entries with no resolution or an unusable key', () => {
    expect(() => parse("lockfileVersion: '9.0'\npackages:\n  x@1.0.0: {}\n")).toThrow(/"x@1\.0\.0".*resolution/);
    for (const k of ['"@1.0.0"', '"x"', '"x@"', '"@s@1"', '"@s/@1"', '"@/n@1"']) {
      const t = `lockfileVersion: '9.0'\npackages:\n  ${k}:\n    resolution: {integrity: sha512-x}\n`;
      expect(() => parse(t), k).toThrow(LockfileError);
    }
    expect(() => parse(mk('    resolution: {}').replace('    resolution: {integrity: sha512-x}\n', ''))).toThrow(/resolution/);
  });

  it('lockfileVersion gate', () => {
    for (const v of ["'6.0'", '6.0', "'5.4'", '5']) {
      expect(() => parse(`lockfileVersion: ${v}\npackages: {}\n`), v).toThrow(/regenerate with pnpm >=9/);
    }
    for (const v of ['9', '9.0', "'9.0'", "'10.0'"]) expect(() => parse(`lockfileVersion: ${v}\n`), v).not.toThrow();
    for (const v of ['"abc"', '[]', 'true', '""']) expect(() => parse(`lockfileVersion: ${v}\n`), v).toThrow(LockfileError);
    expect(() => parse('packages: {}\n')).toThrow(/lockfileVersion/);
    expect(() => parse('- a\n')).toThrow(LockfileError);
    expect(() => parse('')).toThrow(LockfileError);
  });

  it('git commit only when 40-hex, lowercased', () => {
    const t = (r: string) => `lockfileVersion: '9.0'\npackages:\n  x@git+https://h/x.git#main:\n    resolution: ${r}\n    version: 1.0.0\n`;
    const a = parse(t('{commit: main, repo: https://h/x.git, type: git}'))[0]!;
    expect(a.source).toBe('git');
    expect(a.commit).toBeUndefined();
    const b = parse(t(`{commit: ${SHA.toUpperCase()}, repo: https://h/x.git, type: git}`))[0]!;
    expect(b.commit).toBe(SHA);
    const c = parse(t('{repo: https://h/x.git}'))[0]!;
    expect(c.source).toBe('git');
  });

  it('plain-registry tarball path and tarball URLs; file: tarballs', () => {
    const t = (key: string, r: string) => `lockfileVersion: '9.0'\npackages:\n  ${key}:\n    resolution: ${r}\n`;
    expect(parse(t('x@1.0.0', '{integrity: sha512-x, tarball: https://r/x/-/x-1.0.0.tgz}'))[0]!.source).toBe('registry');
    expect(parse(t('x@1.0.0', '{integrity: sha512-x, tarball: https://r/dl/x.tgz}'))[0]!.source).toBe('tarball');
    expect(parse(t('x@1.0.0', '{tarball: file:../x.tgz}'))[0]!.source).toBe('file');
    expect(parse(t('x@https://h/x.tgz', '{tarball: https://h/x.tgz}'))[0]).toMatchObject({ source: 'tarball', version: 'https://h/x.tgz' });
    expect(parse(t('x@file:../x', '{directory: ../x, type: directory}'))[0]!.source).toBe('file');
    expect(() => parse(t('x@1.0.0', '{tarball: ftp://h/x.tgz}'))).toThrow(/"x@1\.0\.0"/);
    expect(() => parse(t('x@1.0.0', '{type: svn}'))).toThrow(/"x@1\.0\.0"/);
  });

  it('unquoted and quoted keys, scoped names', () => {
    const p = parse(lock);
    expect(p.find((x) => x.name === 'plain')).toBeDefined();
    expect(p.find((x) => x.name === '@kitty-fixture/c')).toBeDefined();
  });

  it('strips a BOM and parses a CRLF copy identically', () => {
    const base = JSON.stringify(parse(lock).map(({ line, ...r }) => r));
    expect(parse('\ufeff' + lock).length).toBe(parse(lock).length);
    expect(JSON.stringify(parse(lock.replace(/\n/g, '\r\n')).map(({ line, ...r }) => r))).toBe(base);
  });

  it('rejects aliases, duplicate keys and invalid YAML without echoing content', () => {
    const alias = "lockfileVersion: '9.0'\npackages:\n  x@1.0.0: &a\n    resolution: {integrity: sha512-x}\n  y@1.0.0: *a\n";
    expect(() => parse(alias)).toThrow(LockfileError);
    expect(() => parse("lockfileVersion: '9.0'\nlockfileVersion: '9.0'\n")).toThrow(LockfileError);
    let msg = '';
    try { parse("lockfileVersion: '9.0'\npackages: [unterminated-secret-token\n"); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/invalid YAML/);
    expect(msg).not.toContain('unterminated-secret-token');
  });

  it('link: importers produce deduped link entries; workspace importers are skipped', () => {
    const l = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      w:
        specifier: link:packages/w
        version: link:packages/w
  packages/w:
    dependencies:
      w:
        specifier: link:.
        version: link:../w
  packages/v:
    devDependencies:
      w:
        specifier: link:../w
        version: link:../w
`;
    const p = parse(l);
    expect(p.map((x) => [x.name, x.source, x.resolved])).toEqual([
      ['w', 'link', 'packages/w'],
      ['w', 'link', '../w'],
    ]);
  });

  it('reports real line numbers', () => {
    const lines = lock.split('\n');
    const p = parse(lock);
    for (const x of p.filter((y) => y.source !== 'link')) {
      expect(x.line, x.name).toBeDefined();
      expect(lines[x.line! - 1]).toMatch(/^ {2}\S.*:$/);
    }
    expect(lines[p.find((x) => x.name === 'plain')!.line! - 1]).toBe('  plain@2.0.0:');
    expect(lines[p.find((x) => x.name === '@kitty-fixture/b')!.line! - 1]).toBe("  '@kitty-fixture/b@1.0.0':");
    const a2 = p.find((x) => x.name === '@kitty-fixture/a' && x.source === 'tarball')!;
    expect(lines[a2.line! - 1]).toContain('a@http://');
  });

  it('line scanner handles double-quoted, single-quote escapes, and ignores snapshots-only keys', () => {
    const l = `lockfileVersion: '9.0'\npackages:\n\n  "x@1.0.0":\n    resolution: {integrity: sha512-x}\n  'it''s@1.0.0':\n    resolution: {integrity: sha512-y}\nsnapshots:\n  "x@1.0.0": {}\n  'it''s@1.0.0': {}\n`;
    const p = parse(l);
    expect(p.find((x) => x.name === 'x')!.line).toBe(4);
    expect(p.find((x) => x.name === "it's")!.line).toBe(6);
  });

  it('parses a 20k-entry lockfile quickly with correct lines', () => {
    let t = "lockfileVersion: '9.0'\n\npackages:\n\n";
    for (let i = 0; i < 20000; i++) t += `  '@kitty-fixture/p${i}@1.0.0':\n    resolution: {integrity: sha512-x}\n\n`;
    t += 'snapshots:\n\n';
    for (let i = 0; i < 20000; i++) t += `  '@kitty-fixture/p${i}@1.0.0': {}\n\n`;
    const s = Date.now();
    const got = parse(t);
    expect(Date.now() - s).toBeLessThan(3000);
    expect(got).toHaveLength(20000);
    expect(t.split('\n')[got[19999]!.line! - 1]).toBe("  '@kitty-fixture/p19999@1.0.0':");
  });

  it('hostile 2 MB lines in the lockfile do not stall the line scanner', () => {
    const big = "'" + "''".repeat(1_000_000);
    const tail = `snapshots:\n  x@1.0.0: {}\n`;
    const base = "lockfileVersion: '9.0'\npackages:\n  x@1.0.0:\n    resolution: {integrity: sha512-x}\n";
    for (const junk of [`  ${big}: 1\n`, `  "${'\\"'.repeat(1_000_000)}: 1\n`, `  ${'a'.repeat(2_000_000)}\n`]) {
      const s = Date.now();
      // junk entry is a malformed package (yaml may accept or reject); we only require bounded time and no crash type other than LockfileError
      try { parse(base + junk + tail); } catch (e) { expect(e).toBeInstanceOf(LockfileError); }
      expect(Date.now() - s).toBeLessThan(2000);
    }
  });

  it('yamlSectionKeyLines is linear on 2 MB hostile lines', () => {
    const body = (j: string) => `packages:\n  ${j}\n  ok@1.0.0:\n    a: 1\n`;
    for (const junk of ["'" + "''".repeat(1_000_000), '"' + '\\"'.repeat(1_000_000), ':'.repeat(2_000_000), 'a'.repeat(2_000_000), "'" + 'a'.repeat(2_000_000) + ' :']) {
      const s = Date.now();
      const m = yamlSectionKeyLines(body(junk), 'packages');
      expect(Date.now() - s).toBeLessThan(1000);
      expect(m.get('ok@1.0.0')).toBe(3);
    }
  });

  it('huge quoted key at 2 MB is quoted and clipped in errors', () => {
    const key = 'k'.repeat(2_000_000);
    let msg = '';
    try { parse(`lockfileVersion: '9.0'\npackages:\n  ${key}@1.0.0: 5\n`); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/^pnpm-lock\.yaml: /);
    expect(msg.length).toBeLessThan(300);
    expect(msg).not.toContain('kkkkkkkk');
    // a long key that yaml accepts (under its 1024 limit) is quoted and clipped
    let m2 = '';
    try { parse(`lockfileVersion: '9.0'\npackages:\n  ${'k'.repeat(900)}@1.0.0: 5\n`); } catch (e) { m2 = (e as Error).message; }
    expect(m2).toContain('"' + 'k'.repeat(80) + '…"');
  });
});

describe('pnpm approvals', () => {
  it('reads allowBuilds, legacy lists, package.json#pnpm and suppresses false/never', () => {
    expect(parsePnpmApprovals(ws, pj)).toEqual([
      { name: '@kitty-fixture/a', pm: 'pnpm', via: 'pnpm-workspace.yaml#allowBuilds' },
      { name: '@kitty-fixture/b', pm: 'pnpm', via: 'pnpm-workspace.yaml#allowBuilds' },
      { name: '@kitty-fixture/legacy', pm: 'pnpm', via: 'package.json#pnpm.onlyBuiltDependencies' },
      { name: 'plain', pm: 'pnpm', via: 'pnpm-workspace.yaml#onlyBuiltDependencies' },
    ]);
  });

  it('false in allowBuilds beats true elsewhere; ignoredBuiltDependencies suppresses', () => {
    const w = 'allowBuilds:\n  x: false\nonlyBuiltDependencies: [x, y, z]\nignoredBuiltDependencies: [z]\n';
    expect(parsePnpmApprovals(w, undefined).map((a) => a.name)).toEqual(['y']);
    expect(parsePnpmApprovals('allowBuilds:\n  x@1.0.0: false\n  x: true\n', undefined)).toEqual([]);
  });

  it('strips BOM; missing files give none; CRLF fine', () => {
    expect(parsePnpmApprovals('\ufeffallowBuilds:\r\n  x: true\r\n', undefined)).toHaveLength(1);
    expect(parsePnpmApprovals(undefined, '\ufeff{"pnpm":{"onlyBuiltDependencies":["x"]}}')).toHaveLength(1);
    expect(parsePnpmApprovals(undefined, undefined)).toEqual([]);
    expect(parsePnpmApprovals(undefined, '{"name":"x"}')).toEqual([]);
  });

  it('malformed input throws quoted UsageError, never raw', () => {
    const secret = 'fake-token-do-not-echo';
    const cases: [string | undefined, string | undefined][] = [
      [`allowBuilds: [${secret}\n`, undefined],
      [`allowBuilds: ${secret}\n`, undefined],
      [`allowBuilds:\n  "": true\n`, undefined],
      [`onlyBuiltDependencies: ${secret}\n`, undefined],
      [`onlyBuiltDependencies: [1]\n`, undefined],
      [`onlyBuiltDependencies: [""]\n`, undefined],
      ['- a\n', undefined],
      [`allowBuilds: &a {x: true}\nother: *a\n`, undefined],
      [undefined, `{${secret}`],
      [undefined, `{"pnpm":${JSON.stringify(secret)}}`],
      [undefined, `{"pnpm":{"onlyBuiltDependencies":${JSON.stringify(secret)}}}`],
    ];
    for (const [w, p] of cases) {
      let msg = '';
      try { parsePnpmApprovals(w, p); } catch (e) { expect(e).toBeInstanceOf(UsageError); msg = (e as Error).message; }
      expect(msg, String(w ?? p)).not.toBe('');
      expect(msg.length).toBeLessThan(300);
      if (!msg.includes(JSON.stringify(secret))) expect(msg).not.toContain(secret);
    }
  });

  it('non-boolean allowBuilds values (install placeholders) approve nothing', () => {
    expect(parsePnpmApprovals("allowBuilds:\n  x: 'set me'\n  y: ~\n", undefined)).toEqual([]);
  });

  it('is registered and reads through ReadFile', async () => {
    const files: Record<string, string> = { 'pnpm-workspace.yaml': ws, 'package.json': pj };
    const read = async (p: string) => files[p];
    expect((await pnpmApprovals.read(read)).length).toBe(4);
    expect((await readApprovals(['pnpm'], read)).length).toBe(4);
    expect(await readApprovals(['npm'], read)).toEqual([]);
  });
});
