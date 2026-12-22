import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pnpmAdapter } from '../../src/lockfiles/pnpm.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { registeredAdapters } from '../../src/lockfiles/detect.js';
import { parsePnpmApprovals, pnpmApprovals } from '../../src/approvals/pnpm.js';
import { readApprovals } from '../../src/approvals/index.js';
import { yamlSectionKeyLines } from '../../src/util/lines.js';
import { UsageError } from '../../src/core/model.js';
import { runCheck } from '../../src/core/engine.js';
import { pmInstallRedirect } from '../../src/registry/effective.js';
import { createRegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfig, loadRegistryConfigFromDisk } from '../../src/registry/config.js';
import { startFakeRegistry } from '../fake-registry/server.js';
import { memReader, npmProject } from '../helpers/npm-project.js';

const dir = new URL('../fixtures/pnpm/adapter/', import.meta.url);
const lock = readFileSync(new URL('pnpm-lock.yaml', dir), 'utf8');
const ws = readFileSync(new URL('pnpm-workspace.yaml', dir), 'utf8');
const pj = readFileSync(new URL('package.json', dir), 'utf8');

const SHA = '0123456789abcdef0123456789abcdef01234567';
const parse = (c: string) => pnpmAdapter.parse(c, 'pnpm-lock.yaml');
const mk = (pkgBody: string, version = "'9.0'") =>
  `lockfileVersion: ${version}\npackages:\n  '@kitty-fixture/x@1.0.0':\n    resolution: {integrity: sha512-x}\n${pkgBody}\n`;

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
      { name: '@kitty-fixture/a', version: '1.0.0', source: 'registry', resolved: 'http://127.0.0.1:36135/@kitty-fixture/a/-/a-1.0.0.tgz', commit: undefined, hasInstallScript: true, hasIntegrity: true },
      { name: '@kitty-fixture/a', version: '1.0.0', source: 'tarball', resolved: 'http://127.0.0.1:36135/-/a-1.0.0.tgz', commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
      { name: '@kitty-fixture/b', version: '1.0.0', source: 'registry', resolved: 'http://127.0.0.1:36135/@kitty-fixture/b/-/b-1.0.0.tgz', commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
      { name: '@kitty-fixture/c', version: '1.0.0', source: 'registry', resolved: undefined, commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
      { name: '@kitty-fixture/d', version: '1.0.0', source: 'registry', resolved: undefined, commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
      { name: '@kitty-fixture/filedep', version: 'file:local/filedep', source: 'file', resolved: 'local/filedep', commit: undefined, hasInstallScript: 'unknown', hasIntegrity: false },
      { name: '@kitty-fixture/gitdep', version: '0.1.0', source: 'git', resolved: 'https://codeload.github.com/kitty-fixture/gitdep/tar.gz/0123456789ABCDEF0123456789abcdef01234567', commit: SHA, hasInstallScript: 'unknown', hasIntegrity: false },
      { name: '@kitty-fixture/gitdep2', version: '0.2.0', source: 'git', resolved: 'https://github.com/kitty-fixture/gitdep2.git', commit: SHA, hasInstallScript: 'unknown', hasIntegrity: false },
      { name: '@kitty-fixture/linkdep', version: '', source: 'link', resolved: 'local/linkdep', commit: undefined, hasInstallScript: false, hasIntegrity: false },
      { name: '@kitty-fixture/plain', version: '2.0.0', source: 'registry', resolved: undefined, commit: undefined, hasInstallScript: 'unknown', hasIntegrity: true },
    ]);
  });

  it('never reports false for a missing requiresBuild', () => {
    for (const p of parse(lock)) if (p.source !== 'link') expect(p.hasInstallScript).not.toBe(false);
  });

  it('requiresBuild true in snapshots also counts; non-boolean is an error', () => {
    const l = `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0':\n    resolution: {integrity: sha512-x}\nsnapshots:\n  '@kitty-fixture/x@1.0.0(@kitty-fixture/y@1.0.0)':\n    requiresBuild: true\n  '@kitty-fixture/y@1.0.0': {}\n`;
    expect(() => parse(l)).toThrow(/@kitty-fixture\/y@1\.0\.0/); // snapshot without packages entry
    const l2 = l.replace("  '@kitty-fixture/y@1.0.0': {}\n", '');
    expect(parse(l2)[0]!.hasInstallScript).toBe(true);
    for (const v of ['"true"', '1', '[]', '{}', 'null']) {
      expect(() => parse(mk(`    requiresBuild: ${v}`)), v).toThrow(LockfileError);
      expect(() => parse(mk(`    requiresBuild: ${v}`)), v).toThrow(/"@kitty-fixture\/x@1\.0\.0"/);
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
      const text = `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0':\n    resolution: {integrity: sha512-x}\n${b}\n`.replace(
        /(    resolution: \{integrity: sha512-x\}\n)(    resolution:)/,
        '$2',
      );
      expect(() => parse(text), b).toThrow(LockfileError);
      expect(() => parse(text), b).toThrow(/"@kitty-fixture\/x@1\.0\.0"/);
    }
    expect(() => parse("lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0': 5\n")).toThrow(/"@kitty-fixture\/x@1\.0\.0"/);
    expect(() => parse("lockfileVersion: '9.0'\npackages: []\n")).toThrow(/"packages"/);
    expect(() => parse("lockfileVersion: '9.0'\nsnapshots: 3\n")).toThrow(/"snapshots"/);
    expect(() => parse("lockfileVersion: '9.0'\nimporters: 3\n")).toThrow(/"importers"/);
    expect(() => parse("lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '@kitty-fixture/a':\n        version: 5\n")).toThrow(/"@kitty-fixture\/a"/);
  });

  it('rejects entries with no resolution or an unusable key', () => {
    expect(() => parse("lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0': {}\n")).toThrow(/"@kitty-fixture\/x@1\.0\.0".*resolution/);
    for (const k of ['"@1.0.0"', '"@kitty-fixture/x"', '"@kitty-fixture/x@"', '"@s@1"', '"@s/@1"', '"@/n@1"']) {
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
    const t = (r: string) => `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@git+https://h/x.git#main':\n    resolution: ${r}\n    version: 1.0.0\n`;
    const a = parse(t('{commit: main, repo: https://h/x.git, type: git}'))[0]!;
    expect(a.source).toBe('git');
    expect(a.commit).toBeUndefined();
    const b = parse(t(`{commit: ${SHA.toUpperCase()}, repo: https://h/x.git, type: git}`))[0]!;
    expect(b.commit).toBe(SHA);
    expect(() => parse(t('{repo: https://h/x.git}'))).toThrow(/without a matching resolution type/);
    expect(() => parse(t('{type: git, repo: https://h/x.git}'))).toThrow(/"repo" and "commit"/);
    expect(() => parse(t(`{type: git, commit: ${SHA}}`))).toThrow(/"repo" and "commit"/);
  });

  it('C1: fetcher is chosen by resolution.type only; mixed shapes are errors', () => {
    const t = (r: string) => `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0':\n    resolution: ${r}\n`;
    const bad = [
      `{commit: ${SHA}, repo: https://h/x.git, tarball: https://evil/x.tgz}`,
      `{commit: ${SHA}, repo: https://h/x.git, integrity: sha512-x}`,
      `{commit: ${SHA}, integrity: sha512-x}`,
      '{repo: https://h/x.git, integrity: sha512-x}',
      '{directory: ../x, tarball: https://evil/x.tgz}',
      '{directory: ../x, integrity: sha512-x}',
      '{type: directory, directory: ../x, commit: ' + SHA + '}',
      '{type: directory, directory: ../x, repo: https://h/x.git}',
      '{type: directory}',
      `{type: git, repo: https://h/x.git, commit: ${SHA}, directory: ../x}`,
      '{type: svn, integrity: sha512-x}',
      '{type: tarball, integrity: sha512-x, tarball: https://h/x.tgz}',
      '{type: "", integrity: sha512-x}',
    ];
    for (const r of bad) {
      expect(() => parse(t(r)), r).toThrow(LockfileError);
      expect(() => parse(t(r)), r).toThrow(/"@kitty-fixture\/x@1\.0\.0"/);
    }
    expect(parse(t(`{type: git, repo: https://h/x.git, commit: ${SHA}}`))[0]!.source).toBe('git');
    expect(parse(t('{type: directory, directory: ../x}'))[0]!.source).toBe('file');
  });

  it('I5: registry only when the tarball URL has the registry layout for name and version', () => {
    const t = (u: string) => `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/l@4.17.21':\n    resolution: {integrity: sha512-evil, tarball: ${u}}\n`;
    expect(parse(t('https://r/@kitty-fixture/l/-/l-4.17.21.tgz'))[0]!.source).toBe('registry');
    expect(parse(t('https://r/@kitty-fixture/evil/-/evil-6.6.6.tgz'))[0]!.source).toBe('tarball');
    expect(parse(t('https://r/@kitty-fixture/l/-/l-9.9.9.tgz'))[0]!.source).toBe('tarball');
    expect(parse(t('https://r/@kitty-fixture/evil/-/l-4.17.21.tgz'))[0]!.source).toBe('tarball');
    expect(parse(t('https://h/dl/x.tgz?/@kitty-fixture/l/-/l-4.17.21.tgz'))[0]!.source).toBe('tarball');
    const scoped = `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/s@1.0.0':\n    resolution: {integrity: sha512-x, tarball: https://r/@kitty-fixture/s/-/s-1.0.0.tgz}\n`;
    expect(parse(scoped)[0]!.source).toBe('registry');
  });

  it('M5: explicit requiresBuild false is unknown; version field beats the key', () => {
    expect(parse(mk('    requiresBuild: false'))[0]!.hasInstallScript).toBe('unknown');
    const t = `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@https://h/x.tgz':\n    resolution: {tarball: https://h/x.tgz}\n    version: 3.0.0\n`;
    expect(parse(t)[0]).toMatchObject({ name: '@kitty-fixture/x', version: '3.0.0' });
  });

  it('M1: snapshot keys naming Object.prototype members are not matched', () => {
    expect(() => parse("lockfileVersion: '9.0'\nsnapshots:\n  constructor: {}\n")).toThrow(/no matching/);
    expect(() => parse("lockfileVersion: '9.0'\nsnapshots:\n  toString: {}\n")).toThrow(/no matching/);
  });

  it('C2/I1: YAML constructs that other parsers read differently are rejected', () => {
    const pk = (body: string) => `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0':\n${body}`;
    const cases = [
      pk("    resolution: {integrity: sha512-x, <<: {type: git, repo: 'https://h/x.git', commit: " + SHA + '}}\n'),
      pk("    resolution: {integrity: sha512-x, '<<': {type: git}}\n"),
      pk('    resolution: {integrity: sha512-x}\n    <<: {version: 9.9.9}\n'),
      "%YAML 1.1\n---\n" + pk('    resolution: {integrity: sha512-x}\n'),
      "%TAG !e! tag:example.com,2000:\n---\n" + pk('    resolution: {integrity: sha512-x}\n'),
      "lockfileVersion: '9.0'\npackages: !!set {a}\n",
      "lockfileVersion: '9.0'\npackages: !!omap []\n",
      pk('    resolution: {integrity: !!binary c2hh}\n'),
      "lockfileVersion: '9.0'\npackages: !!map {}\n",
      pk('    resolution: {integrity: sha512-x}\n    version: !!str 1\n'),
    ];
    for (const c of cases) expect(() => parse(c), c).toThrow(LockfileError);
  });

  it('I1c: keys that collapse to the same JS property are duplicates', () => {
    const dups = [
      "lockfileVersion: '9.0'\n1: a\n'1': b\n",
      "lockfileVersion: '9.0'\n0x7b: a\n'123': b\n",
      "lockfileVersion: '9.0'\ntrue: a\n'true': b\n",
      "lockfileVersion: '9.0'\n~: a\n'': b\n",
      "lockfileVersion: '9.0'\nnull: a\n'': b\n",
      "lockfileVersion: '9.0'\npackages: {}\npackages: {}\n",
      `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/a@1.0.0': {}\n  "@kitty-fixture/a@1.0.0": {}\n`,
    ];
    for (const d of dups) expect(() => parse(d), d).toThrow(/DUPLICATE_KEY|invalid YAML/);
  });

  it('plain-registry tarball path and tarball URLs; file: tarballs', () => {
    const t = (key: string, r: string) => `lockfileVersion: '9.0'\npackages:\n  '${key}':\n    resolution: ${r}\n`;
    expect(parse(t('@kitty-fixture/x@1.0.0', '{integrity: sha512-x, tarball: https://r/@kitty-fixture/x/-/x-1.0.0.tgz}'))[0]!.source).toBe('registry');
    expect(parse(t('@kitty-fixture/x@1.0.0', '{integrity: sha512-x, tarball: https://r/dl/x.tgz}'))[0]!.source).toBe('tarball');
    expect(parse(t('@kitty-fixture/x@1.0.0', '{tarball: file:../x.tgz}'))[0]!.source).toBe('file');
    expect(parse(t('@kitty-fixture/x@https://h/x.tgz', '{tarball: https://h/x.tgz}'))[0]).toMatchObject({ source: 'tarball', version: 'https://h/x.tgz' });
    expect(parse(t('@kitty-fixture/x@file:../x', '{directory: ../x, type: directory}'))[0]!.source).toBe('file');
    expect(() => parse(t('@kitty-fixture/x@1.0.0', '{tarball: ftp://h/x.tgz}'))).toThrow(/"@kitty-fixture\/x@1\.0\.0"/);
    expect(() => parse(t('@kitty-fixture/x@1.0.0', '{type: svn}'))).toThrow(/"@kitty-fixture\/x@1\.0\.0"/);
  });

  // R107 audit: pnpm 10's pickFetcher sends a `tarball` it calls git-hosted (isGitHostedPkgUrl: codeload.github.com,
  // bitbucket.org or gitlab.com, containing "tar.gz") to its gitHostedTarball fetcher, which runs preparePackage (the
  // package's prepare scripts) and repacks the files: not what scriptkitty fingerprints for a registry entry
  it('R107: a registry-shaped tarball URL pnpm fetches as a git-hosted package is not a registry entry', () => {
    const t = (u: string) => `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0':\n    resolution: {integrity: sha512-x, tarball: '${u}'}\n`;
    for (const u of [
      'https://gitlab.com/a/@kitty-fixture/x/-/x-1.0.0.tgz?tar.gz',
      'https://bitbucket.org/tar.gz/@kitty-fixture/x/-/x-1.0.0.tgz',
      'https://gitlab.com/a/@kitty-fixture/x/-/x-1.0.0.tgz#tar.gz',
      // pnpm (pkgSnapshotToResolution) normalizes the URL with new URL() before pickFetcher looks at it
      'HTTPS://GitLab.COM:443/a/@kitty-fixture/x/-/x-1.0.0.tgz?tar.gz',
      'https://codeload.github.com/a/@kitty-fixture/x/-/x-1.0.0.tgz?tar.gz',
    ]) {
      expect(parse(t(u))[0]!.source, u).toBe('tarball');
    }
    // without "tar.gz", or with credentials before the host, pnpm fetches it as a plain remote tarball
    expect(parse(t('https://gitlab.com/api/v4/packages/npm/@kitty-fixture/x/-/x-1.0.0.tgz'))[0]!.source).toBe('registry');
    expect(parse(t('https://u@gitlab.com/a/@kitty-fixture/x/-/x-1.0.0.tgz?tar.gz'))[0]!.source).toBe('registry');
  });

  it('unquoted and quoted keys, scoped names', () => {
    const p = parse(lock);
    expect(p.find((x) => x.name === '@kitty-fixture/plain')).toBeDefined();
    expect(p.find((x) => x.name === '@kitty-fixture/c')).toBeDefined();
  });

  it('strips a BOM and parses a CRLF copy identically', () => {
    const base = JSON.stringify(parse(lock).map(({ line, ...r }) => r));
    expect(parse('\ufeff' + lock).length).toBe(parse(lock).length);
    expect(JSON.stringify(parse(lock.replace(/\n/g, '\r\n')).map(({ line, ...r }) => r))).toBe(base);
  });

  it('rejects aliases, duplicate keys and invalid YAML without echoing content', () => {
    const alias = "lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0': &a\n    resolution: {integrity: sha512-x}\n  '@kitty-fixture/y@1.0.0': *a\n";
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
      '@kitty-fixture/w':
        specifier: link:packages/w
        version: link:packages/w
  packages/w:
    dependencies:
      '@kitty-fixture/w':
        specifier: link:.
        version: link:../w
  packages/v:
    devDependencies:
      '@kitty-fixture/w':
        specifier: link:../w
        version: link:../w
`;
    const p = parse(l);
    expect(p.map((x) => [x.name, x.source, x.resolved])).toEqual([
      ['@kitty-fixture/w', 'link', 'packages/w'],
      ['@kitty-fixture/w', 'link', '../w'],
    ]);
  });

  it('reports real line numbers', () => {
    const lines = lock.split('\n');
    const p = parse(lock);
    for (const x of p.filter((y) => y.source !== 'link')) {
      expect(x.line, x.name).toBeDefined();
      expect(lines[x.line! - 1]).toMatch(/^ {2}\S.*:$/);
    }
    expect(lines[p.find((x) => x.name === '@kitty-fixture/plain')!.line! - 1]).toBe("  '@kitty-fixture/plain@2.0.0':");
    expect(lines[p.find((x) => x.name === '@kitty-fixture/b')!.line! - 1]).toBe("  '@kitty-fixture/b@1.0.0':");
    const a2 = p.find((x) => x.name === '@kitty-fixture/a' && x.source === 'tarball')!;
    expect(lines[a2.line! - 1]).toContain('a@http://');
  });

  it('line scanner handles double-quoted, single-quote escapes, and ignores snapshots-only keys', () => {
    const l = `lockfileVersion: '9.0'\npackages:\n\n  "@kitty-fixture/x@1.0.0":\n    resolution: {integrity: sha512-x}\n  '@kitty-fixture/it''s-quoted@1.0.0':\n    resolution: {integrity: sha512-y}\nsnapshots:\n  "@kitty-fixture/x@1.0.0": {}\n  '@kitty-fixture/it''s-quoted@1.0.0': {}\n`;
    const p = parse(l);
    expect(p.find((x) => x.name === '@kitty-fixture/x')!.line).toBe(4);
    expect(p.find((x) => x.name === "@kitty-fixture/it's-quoted")!.line).toBe(6);
  });

  it('parses a 20k-entry lockfile quickly with correct lines', () => {
    let t = "lockfileVersion: '9.0'\n\npackages:\n\n";
    for (let i = 0; i < 20000; i++) t += `  '@kitty-fixture/p${i}@1.0.0':\n    resolution: {integrity: sha512-x}\n\n`;
    t += 'snapshots:\n\n';
    for (let i = 0; i < 20000; i++) t += `  '@kitty-fixture/p${i}@1.0.0': {}\n\n`;
    const s = Date.now();
    const got = parse(t);
    // R110: local max 1861 ms (Node) / 1608 ms (Bun); ceiling 20000 ms = 10.7x. Catches only gross regressions: a per-entry rescan is ~12-20 s here.
    expect(Date.now() - s).toBeLessThan(20_000);
    expect(got).toHaveLength(20000);
    expect(t.split('\n')[got[19999]!.line! - 1]).toBe("  '@kitty-fixture/p19999@1.0.0':");
  }, 120_000);

  it('hostile 2 MB lines in the lockfile do not stall the line scanner', () => {
    const big = "'" + "''".repeat(1_000_000);
    const tail = `snapshots:\n  '@kitty-fixture/x@1.0.0': {}\n`;
    const base = "lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/x@1.0.0':\n    resolution: {integrity: sha512-x}\n";
    for (const junk of [`  ${big}: 1\n`, `  "${'\\"'.repeat(1_000_000)}: 1\n`, `  ${'a'.repeat(2_000_000)}\n`]) {
      const s = Date.now();
      // junk entry is a malformed package (yaml may accept or reject); we only require bounded time and no crash type other than LockfileError
      try { parse(base + junk + tail); } catch (e) { expect(e).toBeInstanceOf(LockfileError); }
      // R110: local max 148 ms (Node) / 85 ms (Bun); ceiling 2000 ms = 13x. A quadratic scan of 2e6 chars is 4e12 steps.
      expect(Date.now() - s).toBeLessThan(2000);
    }
  }, 60_000);

  it('I2: yamlSectionKeyLines is linear on many colon-less lines', () => {
    const many = 'packages:\n' + '  aaaaaaaaaaaaaaaa\n'.repeat(150_000) + '  ok:\n';
    const s = Date.now();
    const m = yamlSectionKeyLines(many, 'packages');
    // R110: local max 47 ms (Node) / 20 ms (Bun); ceiling 1000 ms = 21x. A quadratic scan of 150k lines is >=2e10 steps.
    expect(Date.now() - s).toBeLessThan(1000);
    expect(m.get('ok')).toBe(150_002);
    const flow = 'packages:\n  {\n' + '  a b c d e f g h\n'.repeat(200_000) + '  }\n';
    const s2 = Date.now();
    yamlSectionKeyLines(flow, 'packages');
    // R110: local max 60 ms (Node) / 28 ms (Bun); ceiling 1000 ms = 16x. A quadratic scan of 200k lines is >=4e10 steps.
    expect(Date.now() - s2).toBeLessThan(1000);
  }, 60_000);

  it('yamlSectionKeyLines is linear on 2 MB hostile lines', () => {
    const body = (j: string) => `packages:\n  ${j}\n  '@kitty-fixture/ok@1.0.0':\n    a: 1\n`;
    for (const junk of ["'" + "''".repeat(1_000_000), '"' + '\\"'.repeat(1_000_000), ':'.repeat(2_000_000), 'a'.repeat(2_000_000), "'" + 'a'.repeat(2_000_000) + ' :']) {
      const s = Date.now();
      const m = yamlSectionKeyLines(body(junk), 'packages');
      // R110: local max 46 ms (Node) / 31 ms (Bun); ceiling 1000 ms = 21x. A quadratic scan of 2e6 chars is 4e12 steps.
      expect(Date.now() - s).toBeLessThan(1000);
      expect(m.get('@kitty-fixture/ok@1.0.0')).toBe(3);
    }
  }, 60_000);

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
      { name: '@kitty-fixture/plain', pm: 'pnpm', via: 'pnpm-workspace.yaml#onlyBuiltDependencies' },
    ]);
  });

  it('false in allowBuilds beats true elsewhere; ignoredBuiltDependencies suppresses', () => {
    const w = `allowBuilds:\n  '@kitty-fixture/x': false\nonlyBuiltDependencies: ['@kitty-fixture/x', '@kitty-fixture/y', '@kitty-fixture/z']\nignoredBuiltDependencies: ['@kitty-fixture/z']\n`;
    expect(parsePnpmApprovals(w, undefined).map((a) => a.name)).toEqual(['@kitty-fixture/y']);
    expect(parsePnpmApprovals(`allowBuilds:\n  '@kitty-fixture/x@1.0.0': false\n  '@kitty-fixture/x': true\n`, undefined)).toEqual([]);
  });

  it('strips BOM; missing files give none; CRLF fine', () => {
    expect(parsePnpmApprovals(`\ufeffallowBuilds:\r\n  '@kitty-fixture/x': true\r\n`, undefined)).toHaveLength(1);
    expect(parsePnpmApprovals(undefined, '\ufeff{"pnpm":{"onlyBuiltDependencies":["@kitty-fixture/x"]}}')).toHaveLength(1);
    expect(parsePnpmApprovals(undefined, undefined)).toEqual([]);
    expect(parsePnpmApprovals(undefined, '{"name":"@kitty-fixture/x"}')).toEqual([]);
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
      [`allowBuilds: &a {'@kitty-fixture/x': true}\nother: *a\n`, undefined],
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
    expect(parsePnpmApprovals("allowBuilds:\n  '@kitty-fixture/x': 'set me'\n  '@kitty-fixture/y': ~\n", undefined)).toEqual([]);
  });

  it('is registered and reads through ReadFile', async () => {
    const files: Record<string, string> = { 'pnpm-workspace.yaml': ws, 'package.json': pj };
    const read = async (p: string) => files[p];
    expect((await pnpmApprovals.read(read)).length).toBe(4);
    expect((await readApprovals(['pnpm'], read)).length).toBe(4);
    expect(await readApprovals(['npm'], read)).toEqual([]);
  });
});

describe('pnpm: what the registry config can and cannot change (R57, R59)', () => {
  const S = '@kitty-fixture/';
  const GOOD = [{ name: `${S}sh`, version: '1.0.0', files: { 'index.js': '1' } }];
  const EVIL = [{ name: `${S}sh`, version: '1.0.0', scripts: { postinstall: 'node pwn.js' }, files: { 'pwn.js': '1' } }];
  const lockText = (integrity: string) =>
    `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '@kitty-fixture/sh':\n        specifier: ^1.0.0\n        version: 1.0.0\npackages:\n  '@kitty-fixture/sh@1.0.0':\n    resolution: {integrity: ${integrity}}\nsnapshots:\n  '@kitty-fixture/sh@1.0.0': {}\n`;
  const PJ = `{"name":"${S}root","version":"0.0.0","private":true,"dependencies":{"${S}sh":"^1.0.0"}}`;
  const clientFor = async (projectRead: ReturnType<typeof memReader>['read']) =>
    createRegistryClient(await loadRegistryConfigFromDisk({ cwd: '/nonexistent', env: { HOME: '/nonexistent' }, projectRead }), { retries: 0 });

  it('R59: an entry with an SRI integrity is pinned by its bytes, whatever registry the head .npmrc names', async () => {
    const good = await startFakeRegistry(GOOD);
    const evil = await startFakeRegistry(EVIL);
    try {
      // the evil tarball carries the same integrity pnpm checks, so the lockfile is unchanged
      const lockfile = lockText(evil.dist(`${S}sh`, '1.0.0').integrity);
      const base = memReader({ 'package.json': PJ, 'pnpm-lock.yaml': lockfile, '.npmrc': `registry=${good.url}\n` });
      const head = memReader({ 'package.json': PJ, 'pnpm-lock.yaml': lockfile, '.npmrc': `registry=${evil.url}\n` });
      const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: await clientFor(base.read) });
      // fingerprinted from scriptkitty's registry against the lockfile SRI: the good bytes fail it, never silent
      expect(report.findings.map((f) => [f.kind, f.name])).toEqual([['INCOMPLETE', `${S}sh`]]);
      expect(report.findings[0]!.detail).toMatch(/integrity/);
      expect(evil.requests).toEqual([]);
      expect(good.requests.length).toBeGreaterThan(0);
      // the evil bytes under the SRI pnpm checks, served by scriptkitty's own registry: fingerprinted as they are
      const r2 = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: await clientFor(head.read) });
      expect(r2.findings).toHaveLength(1);
      expect(['PENDING', 'NEW_SCRIPTED']).toContain(r2.findings[0]!.kind);
    } finally {
      await good.close();
      await evil.close();
    }
  });

  it('R67 (C3): a store-dir or virtual-store-dir set by the repository makes every pnpm entry unverifiable and unpinnable', async () => {
    const good = await startFakeRegistry(EVIL);
    try {
      const lockfile = lockText(good.dist(`${S}sh`, '1.0.0').integrity);
      const plain = memReader({ 'package.json': PJ, 'pnpm-lock.yaml': lockfile, '.npmrc': `registry=${good.url}\n` });
      const r0 = await runCheck({ head: plain.read, headExists: plain.exists, client: await clientFor(plain.read) });
      expect(r0.findings.map((f) => f.kind)).toEqual(['PENDING']);
      const extras: Record<string, string>[] = [
        { '.npmrc': `registry=${good.url}\nstore-dir=.pnpm-store\n` },
        { '.npmrc': `registry=${good.url}\nvirtual-store-dir = vs\n` },
        { '.npmrc': `registry=${good.url}\n`, 'pnpm-workspace.yaml': 'packages: []\nstoreDir: ./.store\n' },
        { '.npmrc': `registry=${good.url}\n`, 'pnpm-workspace.yaml': 'virtualStoreDir: vs\n' },
      ];
      for (const extra of extras) {
        const m = memReader({ 'package.json': PJ, 'pnpm-lock.yaml': lockfile, ...extra });
        const report = await runCheck({ head: m.read, headExists: m.exists, client: await clientFor(m.read) });
        expect(report.findings.map((f) => [f.kind, f.name, f.detail]), JSON.stringify(extra)).toEqual([
          ['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/cannot be pinned; package-manager cache redirected into the repository/)],
        ]);
      }
      // npm is exempt: cacache re-verifies the SRI of whatever its cache holds
      // R69 (N1): keys as pnpm decodes them; YAML that fails strict parsing is unknown, so every entry counts
      const redirect = async (ws: string) => pmInstallRedirect('pnpm', memReader({ 'pnpm-workspace.yaml': ws }).read, { env: {} });
      for (const ws of ['"store\\u0044ir": ./st\n', '"\\x73toreDir": ./st\n', '"virtual\\u0053toreDir": vs\n', 'packages: []\n"STORE-DIR": ./st\n']) {
        expect(await redirect(ws), ws).toMatch(/package-manager cache redirected into the repository/);
      }
      for (const ws of ['a: &x 1\nb: *x\n', 'a: !!str 1\n', 'a: [\n']) expect(await redirect(ws), ws).toMatch(/cannot read pnpm-workspace\.yaml/);
      expect(await redirect('packages:\n  - pkgs/*\nonlyBuiltDependencies:\n  - "@kitty-fixture/sh"\n')).toBeUndefined();
      const npmCache = await pmInstallRedirect('npm', memReader({ '.npmrc': 'cache=./c\n' }).read, { env: {} });
      expect(npmCache).toBeUndefined();
    } finally {
      await good.close();
    }
  });

  it('R70: a committed node_modules (.pnpm layout) is compared with the base: a change is flagged, the same tree quiet', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const lockfile = lockText(good.dist(`${S}sh`, '1.0.0').integrity);
      const base = { 'package.json': PJ, 'pnpm-lock.yaml': lockfile, '.npmrc': `registry=${good.url}\n` };
      const VS = `node_modules/.pnpm/@kitty-fixture+sh@1.0.0/node_modules/${S}sh`;
      const nm = { ...base, 'node_modules/.modules.yaml': 'layoutVersion: 5\n', [`${VS}/package.json`]: `{"name":"${S}sh","version":"1.0.0"}`, [`${VS}/index.js`]: '1' };
      const run = async (h: Record<string, string>, b: Record<string, string>) => {
        const head = memReader(h);
        const bs = memReader(b);
        return runCheck({ head: head.read, headExists: head.exists, base: bs.read, baseExists: bs.exists, client: await clientFor(bs.read) });
      };
      expect((await run(nm, nm)).findings).toEqual([]);
      const flagged = [['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/^tarball dependency: cannot be pinned; .*node_modules/)]];
      const brief = (r: Awaited<ReturnType<typeof run>>) => r.findings.map((f) => [f.kind, f.name, f.detail]);
      expect(brief(await run(nm, base))).toEqual(flagged);
      expect(brief(await run({ ...nm, [`${VS}/package.json`]: `{"name":"${S}sh","version":"1.0.0","scripts":{"postinstall":"node pwn.js"}}` }, nm))).toEqual(flagged);
      expect(brief(await run({ ...nm, 'node_modules/.pnpm/@kitty-fixture+sh@1.0.0/x.js': 'x' }, nm))).toEqual(flagged);
      expect(brief(await run({ ...nm, 'node_modules/.modules.yaml': 'layoutVersion: 6\n' }, nm))).toEqual([
        ['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/belongs to no package/)],
      ]);
      // pnpm-workspace.yaml packages: a workspace's own node_modules
      const ws = { ...nm, 'pnpm-workspace.yaml': 'packages:\n  - "tools/**"\n', 'tools/x/y/package.json': '{}' };
      expect(brief(await run({ ...ws, [`tools/x/y/node_modules/${S}sh/index.js`]: 'pwn()' }, ws))).toEqual(flagged);
      // R78 (m5): a .gitattributes changed while a committed node_modules exists (git may check out other bytes)
      const attr = [['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/\.gitattributes/)]];
      expect(brief(await run({ ...nm, '.gitattributes': '* text eol=crlf\n' }, nm))).toEqual(attr);
      expect(brief(await run({ ...ws, 'tools/x/.gitattributes': '*.js filter=kitty\n', [`tools/x/y/node_modules/${S}sh/index.js`]: 'x' }, { ...ws, [`tools/x/y/node_modules/${S}sh/index.js`]: 'x' }))).toEqual(attr);
      expect((await run({ ...nm, '.gitattributes': '* text\n' }, { ...nm, '.gitattributes': '* text\n' })).findings).toEqual([]);
      // no committed node_modules: nothing is checked out from it
      expect((await run({ ...base, '.gitattributes': '*.js filter=kitty\n' }, base)).findings).toEqual([]);
    } finally {
      await good.close();
    }
  });

  it('R71: the committed node_modules is read from the head commit, so one in the working tree only is not committed', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const lockfile = lockText(good.dist(`${S}sh`, '1.0.0').integrity);
      const base = { 'package.json': PJ, 'pnpm-lock.yaml': lockfile, '.npmrc': `registry=${good.url}\n` };
      const VS = `node_modules/.pnpm/@kitty-fixture+sh@1.0.0/node_modules/${S}sh`;
      // what an install (or a restored CI cache) leaves in the working tree
      const installed = { ...base, 'node_modules/.modules.yaml': 'layoutVersion: 5\n', [`${VS}/package.json`]: `{"name":"${S}sh","version":"1.0.0","scripts":{"postinstall":"node pwn.js"}}` };
      const run = async (work: Record<string, string>, committed: Record<string, string>) => {
        const head = memReader(work);
        const commit = memReader(committed);
        const bs = memReader(base);
        return runCheck({ head: head.read, headExists: head.exists, headCommitted: commit.read, base: bs.read, baseExists: bs.exists, client: await clientFor(bs.read) });
      };
      expect((await run(installed, base)).findings).toEqual([]);
      expect((await run(installed, installed)).findings.map((f) => [f.kind, f.name])).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      // committed but deleted from the working tree: still what the commit installs
      expect((await run(base, installed)).findings.map((f) => [f.kind, f.name])).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      // a commit without the lockfile under review is not the checkout: the working tree counts as committed
      const { 'pnpm-lock.yaml': _lock, ...unrelated } = base;
      expect((await run(installed, unrelated)).findings.map((f) => [f.kind, f.name])).toEqual([['UNVERIFIABLE', `${S}sh`]]);
    } finally {
      await good.close();
    }
  });

  it('R72: a modules-dir set by the repository makes every pnpm entry unverifiable and unpinnable (reviewer probe pmd)', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const lockfile = lockText(good.dist(`${S}sh`, '1.0.0').integrity);
      // probe pmd: pnpm-workspace.yaml `modulesDir: deps` with a committed deps/.pnpm tree pnpm reuses
      const m = memReader({ 'package.json': PJ, 'pnpm-lock.yaml': lockfile, '.npmrc': `registry=${good.url}\n`, 'pnpm-workspace.yaml': 'modulesDir: deps\n' });
      const report = await runCheck({ head: m.read, headExists: m.exists, client: await clientFor(m.read) });
      expect(report.findings.map((f) => [f.kind, f.name, f.detail])).toEqual([
        ['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/cannot be pinned; package-manager cache redirected into the repository \(pnpm-workspace\.yaml sets a pnpm modules directory\)/)],
      ]);
      const redirect = async (files: Record<string, string>) => pmInstallRedirect('pnpm', memReader(files).read, { env: {} });
      for (const npmrc of ['modules-dir=deps\n', 'modules_dir = deps\n', 'MODULES-DIR=deps\n', '"modules-dir"=deps\n', 'modulesDir=deps\n', 'modules-dir[]=deps\n']) {
        expect(await redirect({ '.npmrc': npmrc }), npmrc).toMatch(/\.npmrc sets a pnpm modules directory/);
      }
      for (const ws of ['modulesDir: deps\n', '"modules\\u0044ir": deps\n', 'MODULES-DIR: deps\n', 'modules_dir: deps\n']) {
        expect(await redirect({ 'pnpm-workspace.yaml': ws }), ws).toMatch(/pnpm-workspace\.yaml sets a pnpm modules directory/);
      }
      // R78 (I1): pnpm 10.28 expands ${VAR} in .npmrc keys (probe18: ${KITTY_K}=deps with KITTY_K=modules-dir)
      for (const npmrc of ['${KITTY_K}=deps\n', 'modules-${KITTY_K}=deps\n']) {
        expect(await redirect({ '.npmrc': npmrc }), npmrc).toMatch(/\.npmrc key is read from the environment/);
      }
      // R78a (findings r2 N2): GitLab's documented credential line is no redirect; any other suffix still is
      for (const k of ['//${KITTY_H}/:_authToken', '//${KITTY_H}/:_auth', '//${KITTY_H}/:username', '//${KITTY_H}/:_password', '//${KITTY_H}/:email', '//${KITTY_H}/:certfile', '//${KITTY_H}/:keyfile']) {
        expect(await redirect({ '.npmrc': `${k}=fake-token-x\n` }), k).toBeUndefined();
      }
      expect(await redirect({ '.npmrc': '//${CI_SERVER_HOST}/api/v4/projects/${CI_PROJECT_ID}/packages/npm/:_authToken=${CI_JOB_TOKEN}\n' })).toBeUndefined();
      for (const k of ['//${KITTY_H}/:modules-dir', '//${KITTY_H}/:_authToken${KITTY_K}', '${KITTY_K}//h/:_authToken', '//${KITTY_H}/:x']) {
        expect(await redirect({ '.npmrc': `${k}=deps\n` }), k).toMatch(/package-manager cache redirected into the repository/);
      }
      // R69: YAML that fails strict parsing could hide one
      expect(await redirect({ 'pnpm-workspace.yaml': 'a: &x 1\nmodulesDir: *x\n' })).toMatch(/cannot read pnpm-workspace\.yaml/);
      expect(await redirect({ '.npmrc': 'registry=https://registry.npmjs.org/\n', 'pnpm-workspace.yaml': 'packages: []\n' })).toBeUndefined();
    } finally {
      await good.close();
    }
  });

  it('R70: npm is exempt (npm ci deletes node_modules)', async () => {
    const reg = await startFakeRegistry(GOOD);
    try {
      const files = npmProject({ registry: GOOD, deps: [{ name: `${S}sh`, version: '1.0.0' }], dist: (n, v) => reg.dist(n, v) });
      const head = memReader({ ...files, [`node_modules/${S}sh/index.js`]: 'pwn()' });
      const base = memReader(files);
      const client = createRegistryClient(loadRegistryConfig({ files: { npmrc: [`registry=${reg.url}`] }, env: {} }), { retries: 0 });
      const r = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client });
      expect(r.findings).toEqual([]);
    } finally {
      await reg.close();
    }
  });

  it('R59: an entry without an SRI integrity is unverifiable, whatever the config', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const lockfile = `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '@kitty-fixture/sh':\n        specifier: ^1.0.0\n        version: 1.0.0\npackages:\n  '@kitty-fixture/sh@1.0.0':\n    resolution: {tarball: ${good.url}@kitty-fixture/sh/-/sh-1.0.0.tgz}\nsnapshots:\n  '@kitty-fixture/sh@1.0.0': {}\n`;
      const m = memReader({ 'package.json': PJ, 'pnpm-lock.yaml': lockfile, '.npmrc': `registry=${good.url}\n` });
      const report = await runCheck({ head: m.read, headExists: m.exists, client: await clientFor(m.read) });
      expect(report.findings.map((f) => [f.kind, f.name])).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect(good.requests).toEqual([]);
    } finally {
      await good.close();
    }
  });
});
