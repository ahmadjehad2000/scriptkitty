import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readApprovals } from '../../src/approvals/index.js';
import { parseYarnBerryApprovals } from '../../src/approvals/yarn.js';
import { analyzeNames, BERRY_COMPARE_LIMITS, berryInstallFolders, runCheck } from '../../src/core/engine.js';
import { addPin, emptyPins, serializePins } from '../../src/core/pins.js';
import { UsageError, type Report } from '../../src/core/model.js';
import { detectLockfiles, registeredAdapters } from '../../src/lockfiles/detect.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { berryCacheSlugs, berrySlug, yarnBerryAdapter } from '../../src/lockfiles/yarn-berry.js';
import { yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';
import { createRegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfig, loadRegistryConfigFromDisk } from '../../src/registry/config.js';
import { renderMarkdown } from '../../src/report/markdown.js';
import { renderText } from '../../src/report/text.js';
import { startFakeRegistry } from '../fake-registry/server.js';
import { regenerateBerryLockfile } from '../fixtures/yarn-berry/regen.js';
import { berryBuildAllowed, berryConfigFor, berryFetcher, berryModule, berryRead, structUtils } from '../helpers/berry-oracle.js';
import { memReader } from '../helpers/npm-project.js';
import { fsExists, fsReader } from '../../src/util/fsread.js';
import { submoduleRepo } from '../helpers/git-submodule.js';
import { gitHeadReader, gitReader } from '../../src/util/git.js';

const fixture = (f: string): string => readFileSync(new URL(`../fixtures/yarn-berry/adapter/${f}`, import.meta.url), 'utf8');
const lock = fixture('yarn.lock');
const real = (): string => readFileSync(new URL('../fixtures/yarn-berry/real/yarn.lock', import.meta.url), 'utf8');
const SHA = '0123456789abcdef0123456789abcdef01234567';
const S = '@kitty-fixture/';
const parse = (c: string) => yarnBerryAdapter.parse(c, 'yarn.lock');
const META = '__metadata:\n  version: 8\n  cacheKey: 10c0\n\n';
/** One entry: key, resolution, then optional extra lines; linkType defaults to hard, version to 1.0.0. */
const entry = (key: string, resolution: string, o: { version?: string; linkType?: string; extra?: string } = {}): string =>
  `${META}${JSON.stringify(key)}:\n  version: ${o.version ?? '1.0.0'}\n  resolution: ${JSON.stringify(resolution)}\n${o.extra ?? ''}  languageName: node\n  linkType: ${o.linkType ?? 'hard'}\n`;
const err = (c: string, re: RegExp): void => {
  let e: unknown;
  try {
    parse(c);
  } catch (x) {
    e = x;
  }
  expect(e, c).toBeInstanceOf(LockfileError);
  expect((e as Error).message).toMatch(re);
  for (const l of (e as Error).message.split('\n')) expect(l.startsWith('::') || l.startsWith('##[')).toBe(false);
};
const brief = (pkgs: ReturnType<typeof parse>) =>
  pkgs.map((p) => ({ n: p.name, v: p.version, s: p.source, r: p.resolved, c: p.commit, h: p.hasInstallScript }));

describe('yarn berry adapter', () => {
  if (process.env['SCRIPTKITTY_REGEN_BERRY'] === '1') {
    it('regenerates the real Yarn 4.19.0 lockfile', async () => {
      await regenerateBerryLockfile();
    }, 60_000);
  }

  it('is registered; claims a top-level __metadata (R54), never a Yarn 1 header', () => {
    expect(registeredAdapters()).toContain(yarnBerryAdapter);
    expect(yarnBerryAdapter.pm).toBe('yarn-berry');
    expect(yarnBerryAdapter.accepts!(lock)).toBe(true);
    expect(yarnBerryAdapter.accepts!('# yarn lockfile v1\n\n__metadata:\n  version: 8\n')).toBe(false);
    expect(yarnBerryAdapter.accepts!('#  Yarn  Lockfile  V1\n__metadata:\n  version: 8\n')).toBe(false);
    expect(yarnBerryAdapter.accepts!('"a@npm:1":\n  version: 1\n')).toBe(false);
    expect(yarnClassicAdapter.accepts!(lock)).toBe(false);
  });

  it('reads the adapter fixture by resolution locator', () => {
    const H40 = '0123456789abcdef0123456789abcdef01234567';
    const loc = '::locator=%40kitty-fixture%2Froot%40workspace%3A.';
    expect(brief(parse(lock))).toEqual([
      { n: `${S}a`, v: '1.0.2', s: 'registry', r: undefined, c: undefined, h: 'unknown' },
      { n: `${S}b`, v: '2.1.0', s: 'registry', r: undefined, c: undefined, h: 'unknown' },
      { n: `${S}c`, v: '3.0.0', s: 'registry', r: `https://npm.corp.invalid/api/${S}c/-/c-3.0.0.tgz`, c: undefined, h: 'unknown' },
      { n: `${S}d`, v: '1.0.0', s: 'tarball', r: 'https://cdn.invalid/d.tgz', c: undefined, h: 'unknown' },
      { n: `${S}dir`, v: '1.2.3', s: 'file', r: `file:./local/dir#./local/dir::hash=5efce1&locator=%40kitty-fixture%2Froot%40workspace%3A.`, c: undefined, h: 'unknown' },
      { n: `${S}gen`, v: '5.0.0', s: 'file', r: `exec:./gen.js#./gen.js::hash=357891&locator=%40kitty-fixture%2Froot%40workspace%3A.`, c: undefined, h: 'unknown' },
      { n: `${S}git`, v: '0.1.0', s: 'git', r: 'https://github.com/kitty-fixture/git.git', c: H40, h: 'unknown' },
      { n: `${S}gitref`, v: '0.2.0', s: 'git', r: 'git+ssh://git@git.invalid/kitty/gitref.git', c: undefined, h: 'unknown' },
      { n: `${S}http`, v: '1.1.0', s: 'tarball', r: 'https://cdn.invalid/http-1.1.0.tgz', c: undefined, h: 'unknown' },
      { n: `${S}linked`, v: '0.0.0-use.local', s: 'link', r: `link:./local/linked${loc}`, c: undefined, h: 'unknown' },
      { n: `${S}p`, v: '1.0.0', s: 'registry', r: undefined, c: undefined, h: 'unknown' },
      {
        n: `${S}p`,
        v: '1.0.0',
        s: 'file',
        r: `${S}p@patch:${S}p@npm%3A1.0.0#./patches/p.patch::version=1.0.0&hash=c17887&locator=%40kitty-fixture%2Froot%40workspace%3A.`,
        c: undefined,
        h: 'unknown',
      },
      { n: `${S}portal`, v: '0.0.0-use.local', s: 'link', r: `portal:./local/portal${loc}`, c: undefined, h: 'unknown' },
      // R56a: a builtin-only patch is the base npm locator
      { n: `${S}q`, v: '2.0.0', s: 'registry', r: undefined, c: undefined, h: 'unknown' },
      { n: `${S}root`, v: '0.0.0-use.local', s: 'workspace', r: 'workspace:.', c: undefined, h: 'unknown' },
      { n: `${S}tgz`, v: '1.0.0', s: 'file', r: `file:./local/t-1.0.0.tgz#./local/t-1.0.0.tgz::hash=7d9148&locator=%40kitty-fixture%2Froot%40workspace%3A.`, c: undefined, h: 'unknown' },
      { n: `${S}ws`, v: '0.0.0-use.local', s: 'workspace', r: 'workspace:packages/ws', c: undefined, h: 'unknown' },
    ]);
    const pkgs = parse(lock);
    expect(pkgs.every((p) => p.lockfile === 'yarn.lock' && p.integrity === undefined)).toBe(true);
    const lines = lock.split('\n');
    for (const p of pkgs) expect(lines[p.line! - 1], p.name).toMatch(/^"@kitty-fixture\//);
    expect(lines[pkgs[0]!.line! - 1]).toBe('"@kitty-fixture/a@npm:^1.0.0":');
  });

  it('agrees with Yarn 4.19.0 on the adapter fixture: every locator and its fetcher', async () => {
    const y = await berryRead(lock);
    expect(y.packages.size).toBe(17);
    const ours = parse(lock).slice(0, 17);
    expect(ours).toHaveLength(17);
    const yours = [...y.packages.values()];
    for (let i = 0; i < ours.length; i++) {
      const p = ours[i]!;
      expect(yours[i]!.name).toBe(p.name);
      const fetcher = await berryFetcher(`${yours[i]!.name}@${yours[i]!.reference}`);
      // R56a: a builtin-only patch is its base locator (PatchFetcher fetches that, then applies Yarn's own patch)
      const want = { registry: ['NpmSemverFetcher', 'NpmHttpFetcher', ...(yours[i]!.reference.startsWith('patch:') ? ['PatchFetcher'] : [])], tarball: ['NpmHttpFetcher', 'TarballHttpFetcher'], git: ['GitFetcher'], file: ['FileFetcher', 'TarballFileFetcher', 'ExecFetcher', 'PatchFetcher'], link: ['LinkFetcher', 'PortalFetcher'], workspace: ['WorkspaceFetcher'] }[p.source];
      expect(want, `${p.name} ${p.source} ${fetcher}`).toContain(fetcher);
      expect(yours[i]!.linkType).toBe(p.source === 'link' || p.source === 'workspace' ? 'SOFT' : 'HARD');
    }
  });

  it('reads real Yarn 4.19.0 output (registry archive URLs, alias, file:, exec:, patch:, portal:, link:, workspace:, http) as Yarn does', async () => {
    const text = real();
    const pkgs = parse(text);
    const y = await berryRead(text);
    expect(y.lockfileVersion).toBe('10');
    expect(pkgs.map((p) => `${p.name}|${p.source}`)).toEqual([
      `${S}a|tarball`,
      `${S}b|tarball`,
      `${S}dir|file`,
      `${S}gen|file`,
      `${S}http|tarball`,
      `${S}linked|link`,
      `${S}p|tarball`,
      `${S}p|file`,
      `${S}portal|link`,
      `${S}root|workspace`,
      `${S}tgz|file`,
      `${S}ws|workspace`,
    ]);
    expect(pkgs[0]!.resolved).toBe('http://127.0.0.1:4873/-/a-1.1.0.tgz');
    expect(new Set(pkgs.map((p) => p.name))).toEqual(new Set([...y.packages.values()].map((p) => p.name)));
  });

  it('R67d: every entry carries the locator Yarn fetches (a patch source too), as Yarn 4.19.0 reads it', async () => {
    for (const text of [real(), lock]) {
      const y = await berryRead(text);
      const locators = new Set([...y.packages.values()].map((p) => `${p.name}@${p.reference}`));
      for (const p of parse(text)) expect(locators.has(p.berryLocator!), `${p.name} ${p.berryLocator}`).toBe(true);
    }
    const patched = parse(
      entry(`${S}sh@patch:${S}sh@npm%3A^1.0.0#./x.patch`, `${S}sh@patch:${S}sh@npm%3A1.0.0#./x.patch::version=1.0.0&hash=abc`),
    );
    expect(patched.map((p) => [p.source, p.berryLocator])).toEqual([
      ['file', `${S}sh@patch:${S}sh@npm%3A1.0.0#./x.patch::version=1.0.0&hash=abc`],
      ['registry', `${S}sh@npm:1.0.0`],
    ]);
  });

  describe('refuses what Yarn would read differently or never write', () => {
    const reg = (name = `${S}x`, v = '1.0.0') => entry(`${name}@npm:^1.0.0`, `${name}@npm:${v}`, { version: v });
    it('the minimal entry parses', () => {
      expect(brief(parse(reg()))).toEqual([{ n: `${S}x`, v: '1.0.0', s: 'registry', r: undefined, c: undefined, h: 'unknown' }]);
    });
    it('a Yarn 1 header, in any spelling Berry routes to its legacy parser', () => {
      for (const h of ['# yarn lockfile v1\n', '# Yarn  Lockfile  V1\n', '# x\n#\tyarn lockfile v1\r\n']) err(h + reg(), /Yarn 1|legacy/);
    });
    it('no __metadata, or a __metadata that is not a mapping with a numeric version', () => {
      err('"a@npm:1":\n  version: x\n', /__metadata/);
      err('__metadata: x\n', /__metadata/);
      err(reg().replace('version: 8', 'version: x'), /"version"/);
      err(reg().replace('cacheKey: 10c0', 'cacheKey: 10c0\n  extra: y'), /unknown field "extra"/);
    });
    it('YAML Yarn never writes, where js-yaml and yaml could disagree (R42)', () => {
      err(reg().replace('  languageName: node\n', '  languageName: node\n  languageName: node\n'), /DUPLICATE_KEY/);
      err(reg().replace('version: 1.0.0', 'version: &v 1.0.0'), /SUBSET_ANCHOR/);
      err(reg().replace('languageName: node', 'languageName: {a: b}'), /SUBSET_FLOW/);
      err(reg().replace('languageName: node', 'languageName: [node]'), /SUBSET/);
      err(reg().replace('languageName: node', "languageName: 'node'"), /SUBSET_SCALAR_STYLE/);
      err(reg().replace('languageName: node', 'languageName: |\n    node'), /SUBSET/);
      err(reg().replace('languageName: node', 'languageName: no\n    de'), /SUBSET_MULTILINE/);
      err(reg().replace('languageName: node', 'languageName:'), /SUBSET/);
      err(reg().replace('languageName: node', 'languageName: !!str node'), /TAG/);
      err(reg().replace('languageName: node', 'languageName:\tnode'), /SUBSET_CHAR/);
      err(reg().replace('languageName: node\n', 'languageName: node\r'), /SUBSET_CHAR/);
      err(`---\n${reg()}`, /DOCUMENT_MARKER/);
      err(reg().replace('languageName: node', 'languageName: no\u2028de'), /SUBSET_CHAR/);
      err(reg().replace('languageName: node', 'languageName: "no\\x64e"'), /SUBSET_QUOTED/);
    });
    it('unknown or wrong-shaped entry fields (R33)', () => {
      err(reg().replace('  languageName', '  scripts:\n    postinstall: x\n  languageName'), /unknown field "scripts"/);
      err(reg().replace('  languageName', '  optionalDependencies:\n    "@kitty-fixture/y": "npm:1"\n  languageName'), /unknown field "optionalDependencies"/);
      err(reg().replace('  languageName', '  dependencies: x\n  languageName'), /invalid "dependencies"/);
      err(reg().replace('  languageName', '  dependenciesMeta:\n    "@kitty-fixture/y": x\n  languageName'), /invalid "dependenciesMeta"/);
      err(reg().replace(/ {2}resolution: .*\n/, ''), /no "resolution"/);
      err(reg().replace('  linkType: hard\n', ''), /no "linkType"/);
      err(reg().replace('linkType: hard', 'linkType: HARD'), /invalid "linkType"/);
      err(reg().replace(/ {2}version: 1\.0\.0\n/, ''), /no "version"/);
    });
    it('linkType Yarn never writes for the locator: hard link:/portal:/workspace:, soft anything else', () => {
      err(reg().replace('linkType: hard', 'linkType: soft'), /linkType "soft"/);
      err(entry(`${S}l@link:./l`, `${S}l@link:./l`), /linkType "hard"/);
      err(entry(`${S}l@portal:./l`, `${S}l@portal:./l`), /linkType "hard"/);
      err(entry(`${S}w@workspace:.`, `${S}w@workspace:.`), /linkType "hard"/);
    });
    it('a key descriptor Yarn never resolves to that locator (the locator is what Yarn installs for it)', () => {
      err(entry(`${S}x@npm:^1.0.0`, `${S}x@file:./evil`), /never resolves/);
      err(entry(`${S}x@npm:^1.0.0`, `${S}x@link:./evil`, { linkType: 'soft' }), /never resolves/);
      err(entry(`${S}x@npm:^1.0.0`, `${S}y@npm:1.0.0`), /never resolves/);
      err(entry(`${S}x@file:./a`, `${S}x@npm:1.0.0`), /never resolves/);
      err(entry(`${S}x@https://h.invalid/x.tgz`, `${S}x@https://h.invalid/y.tgz`), /different URL/);
      err(entry(`${S}x@^1.0.0`, `${S}x@npm:1.0.0`), /never resolves/);
      err(entry(`${S}x@npm:${S}y@^1`, `${S}x@npm:1.0.0`), /never resolves/);
      // a semver range may name a workspace (transparent workspaces)
      expect(parse(entry(`${S}x@npm:^1.0.0`, `${S}x@workspace:packages/x`, { linkType: 'soft' }))[0]!.source).toBe('workspace');
    });
    it('a resolution no Yarn fetcher takes, or one scriptkitty cannot verify (jsr:, virtual:)', () => {
      err(entry(`${S}x@jsr:^1.0.0`, `${S}x@jsr:1.0.0`), /cannot fetch or scriptkitty cannot verify|never resolves/);
      err(entry(`${S}x@npm:^1.0.0`, `${S}x@virtual:abc#npm:1.0.0`), /cannot fetch/);
      err(entry(`${S}x@npm:^1.0.0`, `${S}x@foo:bar`), /cannot fetch/);
      err(entry(`${S}x@npm:^1.0.0`, 'not a locator'), /invalid "resolution"/);
      err(entry(`${S}x@npm:^1.0.0`, `${S}x@unknown`), /invalid "resolution"/);
      err(entry(`${S}x@npm:^1.0.0`, `Bad Name@npm:1.0.0`), /invalid "resolution"/);
    });
    it('npm references Yarn would fetch as another version or not at all', () => {
      for (const ref of ['npm:v1.0.0', 'npm:=1.0.0', 'npm:1.0.0+b', 'npm:1.0.0#x', 'npm:1.0', 'npm:01.0.0', 'npm:1.0.0::foo=bar', 'npm:1.0.0::__archiveUrl=a&__archiveUrl=b', 'npm:1.0.0::__archiveUrl=file%3A%2F%2Fx', 'npm:1.0.0::__archiveUrl=https%3A%2F%2Fh%2Fa+b']) {
        err(entry(`${S}x@npm:^1.0.0`, `${S}x@${ref}`), /npm resolution|version/);
      }
      err(entry(`${S}x@npm:^1.0.0`, `${S}x@npm:1.0.1`), /"version" that differs/);
    });
    it('__archiveUrl is the downloaded URL: registry only with the registry layout (R44)', () => {
      const p = (u: string) => parse(entry(`${S}x@npm:^1.0.0`, `${S}x@npm:1.0.0::__archiveUrl=${encodeURIComponent(u)}`))[0]!;
      expect(p(`https://r.invalid/${S}x/-/x-1.0.0.tgz`)).toMatchObject({ source: 'registry', resolved: `https://r.invalid/${S}x/-/x-1.0.0.tgz` });
      expect(p('https://r.invalid/x-1.0.0.tgz')).toMatchObject({ source: 'tarball', resolved: 'https://r.invalid/x-1.0.0.tgz' });
      expect(p(`https://r.invalid/${S}y/-/y-1.0.0.tgz`)).toMatchObject({ source: 'tarball' });
    });
    it('git: a commit only from `#commit=<40 hex>` that both GitFetcher and the GitHub archive download use (R34)', () => {
      const g = (ref: string) => parse(entry(`${S}g@github:o/r`, `${S}g@${ref}`))[0]!;
      expect(g(`https://github.com/o/r.git#commit=${SHA}`)).toMatchObject({ source: 'git', commit: SHA, resolved: 'https://github.com/o/r.git' });
      expect(g(`git+ssh://git@h.invalid/o/r.git#commit=${SHA}`)).toMatchObject({ source: 'git', commit: SHA });
      for (const ref of [
        `https://github.com/o/r.git#commit=${SHA.toUpperCase()}`,
        `https://github.com/o/r.git#commit=${SHA}&cwd=sub`,
        `https://github.com/o/r.git#workspace=w&commit=${SHA}`,
        `https://github.com/o/r.git#${SHA}`,
        `https://github.com/o/r.git#head=main`,
        `https://github.com/o/r/tarball/main#commit=${SHA}`,
        'https://github.com/o/r.git',
      ]) {
        const p = g(ref);
        expect(p.source, ref).toBe('git');
        expect(p.commit, ref).toBeUndefined();
      }
    });
    it('patch: is a file entry with the full locator; its base is emitted when it has no entry, never twice', () => {
      const base = entry(`${S}p@npm:1.0.0`, `${S}p@npm:1.0.0`);
      const patched = `\n"${S}p@patch:${S}p@npm%3A1.0.0#./x.patch":\n  version: 1.0.0\n  resolution: "${S}p@patch:${S}p@npm%3A1.0.0#./x.patch::version=1.0.0&hash=abc"\n  languageName: node\n  linkType: hard\n`;
      expect(brief(parse(base + patched)).map((p) => `${p.s}|${p.r ?? ''}`)).toEqual(['registry|', `file|${S}p@patch:${S}p@npm%3A1.0.0#./x.patch::version=1.0.0&hash=abc`]);
      expect(brief(parse(META + patched.slice(1))).map((p) => p.s)).toEqual(['file', 'registry']);
      // nested patch (a user patch over a builtin one): every layer's source is analysed
      const nested = `${META}"${S}p@patch:${S}p@patch%3A${S}p@npm%253A1.0.0%23./a.patch%3A%3Aversion=1.0.0%26hash=1#./b.patch":\n  version: 1.0.0\n  resolution: "${S}p@patch:${S}p@patch%3A${S}p@npm%253A1.0.0%23./a.patch%3A%3Aversion=1.0.0%26hash=1#./b.patch::version=1.0.0&hash=2"\n  languageName: node\n  linkType: hard\n`;
      expect(brief(parse(nested)).map((p) => p.s)).toEqual(['file', 'file', 'registry']);
      err(entry(`${S}p@patch:${S}p@npm%3A1.0.0`, `${S}p@patch:${S}p@npm%3A1.0.0`), /without patch paths/);
      err(entry(`${S}p@patch:${S}p@link%3A./l#./x.patch`, `${S}p@patch:${S}p@link%3A./l#./x.patch::hash=1`), /unsupported source/);
      err(entry(`${S}p@patch:%E0%A4%A#./x.patch`, `${S}p@patch:%E0%A4%A#./x.patch::hash=1`), /invalid source/);
    });
    it('I2: a malformed percent-escape in __archiveUrl or a patch selector is a LockfileError, never a crash', () => {
      err(entry(`${S}x@npm:^1.0.0`, `${S}x@npm:1.0.0::__archiveUrl=https%3A%2F%2Fh%2F%C0`), /npm resolution/);
      err(entry(`${S}x@npm:^1.0.0`, `${S}x@npm:1.0.0::__archiveUrl=%E0%A4%A`), /npm resolution/);
      err(entry(`${S}p@patch:${S}p@npm%3A1.0.0#./%C0.patch`, `${S}p@patch:${S}p@npm%3A1.0.0#./%C0.patch::version=1.0.0&hash=1`), /patch/);
    });
    it('R58: contentId is the checksum Yarn verifies, prefixed with __metadata.cacheKey as Yarn does', () => {
      const c = (meta: string, checksum: string | undefined) =>
        parse(`__metadata:\n${meta}\n"${S}x@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "${S}x@npm:1.0.0"\n${checksum === undefined ? '' : `  checksum: ${checksum}\n`}  languageName: node\n  linkType: hard\n`)[0]!.contentId;
      expect(c('  version: 8\n  cacheKey: 10c0', '10c0/abcd')).toBe('10c0/abcd');
      expect(c('  version: 6\n  cacheKey: 8', 'abcd')).toBe('8/abcd');
      expect(c('  version: 4', 'abcd')).toBe('abcd');
      expect(c('  version: 8\n  cacheKey: 10c0', undefined)).toBeUndefined();
      // every kind of entry carries it (pins bind it for non-registry sources)
      const t = parse(entry(`${S}t@https://cdn.invalid/t.tgz`, `${S}t@https://cdn.invalid/t.tgz`, { extra: '  checksum: 10c0/ffff\n' }))[0]!;
      expect(t).toMatchObject({ source: 'tarball', contentId: '10c0/ffff' });
    });
    it('R56a: a patch is Yarn-builtin only when every path (after its last "!") is builtin<...>, at every layer', () => {
      const pe = (sel: string, src = `${S}q@npm%3A2.0.0`) =>
        parse(`${META}"${S}q@patch:${S}q@npm%3A^2.0.0#${sel}":\n  version: 2.0.0\n  resolution: "${S}q@patch:${src}#${sel}::version=2.0.0&hash=1"\n  languageName: node\n  linkType: hard\n`);
      // builtin: the base npm locator itself (R57 then decides registry or not), no separate base entry
      expect(brief(pe('optional!builtin<compat/q>'))).toEqual([{ n: `${S}q`, v: '2.0.0', s: 'registry', r: undefined, c: undefined, h: 'unknown' }]);
      expect(brief(pe('builtin<compat/q>')).map((p) => p.s)).toEqual(['registry']);
      expect(brief(pe('optional!builtin<compat/q>&builtin<compat/q2>')).map((p) => p.s)).toEqual(['registry']);
      // a builtin over an __archiveUrl base keeps that URL
      const arch = encodeURIComponent(encodeURIComponent(`https://r.invalid/${S}q/-/q-2.0.0.tgz`));
      expect(pe('optional!builtin<compat/q>', `${S}q@npm%3A2.0.0%3A%3A__archiveUrl=${arch}`)[0]).toMatchObject({ source: 'registry', resolved: `https://r.invalid/${S}q/-/q-2.0.0.tgz` });
      // anything else is a repo file
      for (const sel of [
        'optional!builtin<compat/q>&./evil.patch',
        'optional!builtin%3Ccompat/q%3E%26./evil.patch',
        '~builtin<compat/typescript>',
        '~/builtin<compat/q>',
        './builtin<compat/q>',
        'builtin<compat/q>x',
        'builtin<>',
        'optional!builtin<compat/q>&',
      ]) {
        expect(brief(pe(sel)).map((p) => p.s), sel).toEqual(['file', 'registry']);
      }
      // nested: every layer must be builtin
      const inner = (sel: string) => encodeURIComponent(`${S}q@patch:${S}q@npm%3A2.0.0#${sel}::version=2.0.0&hash=1`);
      expect(brief(pe('optional!builtin<compat/q>', inner('optional!builtin<compat/q>'))).map((p) => p.s)).toEqual(['registry']);
      // (the user-patched inner layer is analysed too, as its own file entry)
      expect(brief(pe('optional!builtin<compat/q>', inner('./evil.patch'))).map((p) => p.s)).toEqual(['file', 'file', 'registry']);
      expect(brief(pe('./evil.patch', inner('optional!builtin<compat/q>'))).map((p) => p.s)).toEqual(['file', 'registry']);
      // a builtin patch over another package's source is not that package
      expect(brief(pe('optional!builtin<compat/q>', `${S}other@npm%3A2.0.0`)).map((p) => `${p.n}|${p.s}`)).toEqual([`${S}q|file`, `${S}other|registry`]);
    });
    it('duplicate descriptors or resolutions, empty key segments, keys without a range', () => {
      err(reg() + `\n"${S}x@npm:^1.0.0, ${S}x@npm:1.0.0":\n  version: 1.0.0\n  resolution: "${S}x@npm:1.0.0::__archiveUrl=https%3A%2F%2Fh%2Fx.tgz"\n  languageName: node\n  linkType: hard\n`, /repeats the descriptor/);
      err(reg() + `\n"${S}x@npm:1.0.0":\n  version: 1.0.0\n  resolution: "${S}x@npm:1.0.0"\n  languageName: node\n  linkType: hard\n`, /repeats the "resolution"/);
      err(entry(`${S}x@npm:^1.0.0, `, `${S}x@npm:1.0.0`), /invalid descriptor/);
      err(entry(`${S}x`, `${S}x@npm:1.0.0`), /invalid descriptor/);
      err(entry(`${S}x@unknown`, `${S}x@npm:1.0.0`), /invalid descriptor/);
    });
    it('lockfiles up to version 6 have their protocol-less key ranges normalized to npm:, as Yarn does', () => {
      const v6 = entry(`${S}x@^1.0.0`, `${S}x@npm:1.0.0`).replace('version: 8', 'version: 6');
      expect(parse(v6)[0]!.source).toBe('registry');
    });
    // Node-only (R108): this checks the algorithmic complexity of our own parser code, which does not depend on the
    // runtime. Bun's GC timing on shared CI runners makes a wall-clock growth exponent unreliable, and ci.yml enforces
    // the same code path on Node.
    it.skipIf(typeof process.versions.bun === 'string')('linear time on adversarial input (Yarn\'s own isGitUrl and key-split regexes are quadratic)', () => {
      // Scaling check, not an absolute budget: time sizes n, 4n and 16n (best of 3 after an untimed warm-up) and fit
      // the exponent k = log(t(16n)/t(n)) / log(16): linear is ~1, quadratic ~2. A single ratio of two timings is too
      // noisy under Bun's GC; the fit over a 16x span with a 1.5 bound is not. Times are floored at 5ms.
      const cases: Array<[(n: number) => string, number]> = [
        [(n) => entry(`${S}x@npm:^1.0.0`, `${S}x@https:${'/'.repeat(n)}x`), 300_000],
        [(n) => entry(`${S}x@npm:^1.0.0`, `${S}x@git@${'/'.repeat(n)}x`), 300_000],
        [(n) => entry(`${S}x@npm:^1.0.0${' '.repeat(n)}x`, `${S}x@npm:1.0.0`), 1_500_000],
        [(n) => entry(`${S}x@npm:${'1 '.repeat(n / 2)}!`, `${S}x@npm:1.0.0`), 300_000],
        [(n) => `__metadata${' '.repeat(n)}x\n`, 800_000],
        [(n) => `${'#\n'.repeat(n / 2)}${META}`, 20_000],
      ];
      const time = (c: string): number => {
        let best = Infinity;
        for (let i = 0; i < 3; i++) {
          const t = performance.now();
          try {
            yarnBerryAdapter.accepts!(c);
            parse(c);
          } catch (e) {
            expect(e).toBeInstanceOf(LockfileError);
          }
          best = Math.min(best, performance.now() - t);
        }
        return best;
      };
      const FLOOR = 5;
      for (const [make, n] of cases) {
        const inputs = [n, 4 * n, 16 * n].map(make);
        time(inputs[0]!); // untimed warm-up (JIT/GC)
        const [t1, t4, t16] = inputs.map((c) => Math.max(time(c), FLOOR)) as [number, number, number];
        const k = Math.log(t16 / t1) / Math.log(16);
        expect(k, `${inputs[0]!.slice(0, 40)}: n=${n} t=${t1.toFixed(1)}/${t4.toFixed(1)}/${t16.toFixed(1)}ms k=${k.toFixed(2)}`).toBeLessThan(1.5);
        if (process.env.KITTY_SCALING_LOG) process.stderr.write(`k=${k.toFixed(2)} n=${n} t=${t1.toFixed(1)}/${t4.toFixed(1)}/${t16.toFixed(1)} ${JSON.stringify(inputs[0]!.slice(0, 30))}\n`);
      }
    }, 30_000);
    it('R29: attacker strings in errors are quoted and clipped; no line starts with "::"', () => {
      err(entry(`::error::${'x'.repeat(200)}@npm:^1`, `${S}x@npm:1.0.0`), /entry "::error::x+…"/);
    });
  });
});

describe('yarn berry approvals (dependenciesMeta, R53)', () => {
  const PJ = fixture('package.json');
  it('enableScripts: false in .yarnrc.yml: built: true names, minus any built: false, only for name or name@version keys', async () => {
    expect(parseYarnBerryApprovals(fixture('.yarnrc.yml'), PJ)).toEqual([
      { name: `${S}a`, pm: 'yarn-berry', via: 'package.json#dependenciesMeta.built' },
      { name: `${S}b`, pm: 'yarn-berry', via: 'package.json#dependenciesMeta.built' },
    ]);
    const files = { 'package.json': PJ, '.yarnrc.yml': fixture('.yarnrc.yml'), 'yarn.lock': lock };
    expect((await readApprovals(['yarn-berry'], memReader(files).read)).map((a) => a.name)).toEqual([`${S}a`, `${S}b`]);
  });
  it('enableScripts unset, true, env-interpolated or unparsable as a boolean: Yarn may build everything, no approvals', () => {
    for (const rc of [undefined, '', 'nodeLinker: pnp\n', 'enableScripts: true\n', 'enableScripts: "${KITTY_SCRIPTS:-false}"\n', 'enableScripts: no\n', 'enableScripts:\n']) {
      expect(parseYarnBerryApprovals(rc, PJ), String(rc)).toEqual([]);
    }
    expect(parseYarnBerryApprovals('enableScripts: "0"\n', PJ).map((a) => a.name)).toEqual([`${S}a`, `${S}b`]);
    expect(parseYarnBerryApprovals('enableScripts: false\n', undefined)).toEqual([]);
  });
  it('agrees with Yarn 4.19.0 extractBuildRequest + getDependencyMeta on what an approval means', () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ [`${S}a`]: { built: true } }, `${S}a`, '1.0.0'],
      [{ [`${S}a@1.0.0`]: { built: true } }, `${S}a`, '1.0.0'],
      [{ [`${S}a`]: { built: 'true' } }, `${S}a`, '1.0.0'],
      [{ [`${S}a`]: { built: true }, [`${S}a@1.0.0`]: { built: false } }, `${S}a`, '1.0.0'],
      [{ [`${S}a`]: { built: false } }, `${S}a`, '1.0.0'],
      [{ [`${S}a`]: true }, `${S}a`, '1.0.0'],
      [{ [`${S}a`]: { unplugged: true } }, `${S}a`, '1.0.0'],
    ];
    for (const [meta, name, version] of cases) {
      const pj = JSON.stringify({ name: `${S}root`, dependenciesMeta: meta });
      const approved = parseYarnBerryApprovals('enableScripts: false\n', pj).some((a) => a.name === name);
      // approved (name-level) iff Yarn builds this name at this version with scripts otherwise disabled
      expect(approved, JSON.stringify(meta)).toBe(berryBuildAllowed(pj, false, name, version));
      // with scripts enabled Yarn builds without any approval: nothing is approved
      expect(parseYarnBerryApprovals('enableScripts: true\n', pj)).toEqual([]);
    }
    // a range key makes Yarn 4.19.0 reject the manifest; it approves nothing here
    const ranged = JSON.stringify({ dependenciesMeta: { [`${S}a@^1.0.0`]: { built: true } } });
    expect(berryBuildAllowed(ranged, false, `${S}a`, '1.0.0')).toBe('manifest-error');
    expect(parseYarnBerryApprovals('enableScripts: false\n', ranged)).toEqual([]);
    expect(parseYarnBerryApprovals('enableScripts: false\n', JSON.stringify({ dependenciesMeta: { [`${S}*`]: { built: true } } }))).toEqual([]);
  });
  it('a .yarnrc.yml outside the YAML subset Yarn writes approves nothing; invalid package.json is a usage error', () => {
    const PJA = JSON.stringify({ dependenciesMeta: { [`${S}a`]: { built: true } } });
    expect(parseYarnBerryApprovals('enableScripts: false\nplugins:\n  - path: .yarn/plugins/p.cjs\n    spec: "@yarnpkg/plugin-p"\n', PJA)).toHaveLength(1);
    for (const rc of ['enableScripts: false\na: &x 1\nb: *x\n', 'enableScripts: false\nx: [a]\n', "enableScripts: 'false'\n", 'n\renableScripts: false\n', '---\nenableScripts: false\n', '- a\n', 'enableScripts: false\nenableScripts: true\n']) {
      expect(parseYarnBerryApprovals(rc, PJA), JSON.stringify(rc)).toEqual([]);
    }
    expect(() => parseYarnBerryApprovals('enableScripts: false\n', '{')).toThrow(UsageError);
  });
});

describe('yarn.lock format vs packageManager (R54)', () => {
  const det = (files: Record<string, string>) => {
    const m = memReader(files);
    return detectLockfiles(m.read, m.exists);
  };
  const classic = '# yarn lockfile v1\n\n\n"@kitty-fixture/x@^1":\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/@kitty-fixture/x/-/x-1.0.0.tgz"\n';
  it('a Berry lockfile with packageManager yarn@1.x, or a v1 lockfile with yarn@>=2, is refused', async () => {
    await expect(det({ 'yarn.lock': lock, 'package.json': '{"packageManager":"yarn@1.22.22"}' })).rejects.toThrow(/lockfile format does not match packageManager "yarn@1.22.22"/);
    await expect(det({ 'yarn.lock': classic, 'package.json': '{"packageManager":"yarn@4.19.0+sha512.abc"}' })).rejects.toThrow(LockfileError);
    await expect(det({ 'yarn.lock': classic, 'package.json': '{"packageManager":"yarn@2.4.3"}' })).rejects.toThrow(/does not match/);
  });
  it('a Yarn 1 header with __metadata stays a Yarn 1 lockfile and is refused (R54)', async () => {
    const [d] = await det({ 'yarn.lock': `# yarn lockfile v1\n\n${lock.slice(lock.indexOf('__metadata'))}` });
    expect(d!.adapter.pm).toBe('yarn-classic');
    expect(() => d!.adapter.parse(d!.content, d!.path)).toThrow(LockfileError);
  });
  it('matching, absent, non-yarn or unparsable packageManager is not checked', async () => {
    expect((await det({ 'yarn.lock': lock, 'package.json': fixture('package.json') }))[0]!.adapter.pm).toBe('yarn-berry');
    expect((await det({ 'yarn.lock': classic, 'package.json': '{"packageManager":"yarn@1.22.22"}' }))[0]!.adapter.pm).toBe('yarn-classic');
    for (const pj of ['{}', '{"packageManager":"pnpm@9.0.0"}', '{"packageManager":7}', 'not json']) {
      expect((await det({ 'yarn.lock': lock, 'package.json': pj }))[0]!.adapter.pm).toBe('yarn-berry');
    }
  });
});

describe('yarn berry end to end', () => {
  it('text output notes that Yarn Berry may run every install script', () => {
    const r: Report = {
      schemaVersion: 1,
      tool: { name: 'scriptkitty', version: '0.1.1' },
      lockfiles: [{ path: 'yarn.lock', pm: 'yarn-berry' }],
      summary: { deps: 0, scripted: 0, changed: 0, new: 0, unverifiable: 0, pending: 0, incomplete: 0 },
      findings: [],
    };
    expect(renderText(r, { color: false })).toContain(
      'note: Yarn Berry may run every install script unless .yarnrc.yml sets enableScripts: false; scriptkitty can report but not prevent them',
    );
    expect(renderMarkdown(r)).toContain('Yarn Berry may run every install script unless');
    expect(renderText({ ...r, lockfiles: [{ path: 'package-lock.json', pm: 'npm' }] }, { color: false })).not.toContain('Yarn Berry');
  });

  it('runCheck: a registry entry is fingerprinted from the registry, a patch is unverifiable, links and workspaces are skipped', async () => {
    const r = await startFakeRegistry([{ name: `${S}sh`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } }]);
    try {
      const text =
        entry(`${S}sh@npm:^1.0.0`, `${S}sh@npm:1.0.0`) +
        `\n"${S}sh@patch:${S}sh@npm%3A^1.0.0#./x.patch":\n  version: 1.0.0\n  resolution: "${S}sh@patch:${S}sh@npm%3A1.0.0#./x.patch::version=1.0.0&hash=abc"\n  languageName: node\n  linkType: hard\n` +
        `\n"${S}root@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "${S}root@workspace:."\n  languageName: unknown\n  linkType: soft\n`;
      // I3: the registry comes from .yarnrc.yml, which is all Yarn reads (never .npmrc)
      const m = memReader({ 'package.json': `{"name":"${S}root","packageManager":"yarn@4.19.0"}`, 'yarn.lock': text, '.yarnrc.yml': `npmRegistryServer: "${r.url}"\n` });
      const client = createRegistryClient(await loadRegistryConfigFromDisk({ cwd: '/nonexistent', env: { HOME: '/nonexistent' }, projectRead: m.read }), { retries: 0 });
      const report = await runCheck({ head: m.read, headExists: m.exists, client });
      expect(report.lockfiles).toEqual([{ path: 'yarn.lock', pm: 'yarn-berry' }]);
      expect(report.findings.map((f) => [f.kind, f.name, f.version])).toEqual([
        ['UNVERIFIABLE', `${S}sh`, '1.0.0'],
        ['PENDING', `${S}sh`, '1.0.0'],
      ]);
      expect(report.findings[0]!.detail).toBe('file dependency: not pinned');
      expect(r.requests.map((q) => q.path)).toContain('/-/sh-1.0.0.tgz');
      expect(report.summary.deps).toBe(1);
    } finally {
      await r.close();
    }
  });
});

describe('yarn berry: the registry Yarn fetches from (R57) and what it verifies (R58)', () => {
  const GOOD = [{ name: `${S}sh`, version: '1.0.0', files: { 'index.js': 'module.exports = 1;\n' } }];
  const EVIL = [{ name: `${S}sh`, version: '1.0.0', scripts: { postinstall: 'node pwn.js' }, files: { 'pwn.js': '/* would run */' } }];
  const PJ = `{"name":"${S}root","version":"0.0.0","private":true,"packageManager":"yarn@4.19.0","dependencies":{"${S}sh":"^1.0.0"}}`;
  const ROOT = `\n"${S}root@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "${S}root@workspace:."\n  dependencies:\n    "${S}sh": "npm:^1.0.0"\n  languageName: unknown\n  linkType: soft\n`;
  const shLock = (resolution = `${S}sh@npm:1.0.0`, checksum = '10c0/aaaa') =>
    entry(`${S}sh@npm:^1.0.0`, resolution, { extra: `  checksum: ${checksum}\n` }) + ROOT;
  const rc = (url: string): string => `npmRegistryServer: "${url.replace(/\/$/, '')}"\nenableTelemetry: false\n`;
  const tree = (files: Record<string, string>) => memReader({ 'package.json': PJ, ...files });
  const env = { HOME: '/nonexistent' };
  const clientFor = async (projectRead: ReturnType<typeof memReader>['read']) =>
    createRegistryClient(await loadRegistryConfigFromDisk({ cwd: '/nonexistent', env, projectRead }), { retries: 0 });
  const kinds = (r: Report) => r.findings.map((f) => [f.kind, f.name]);

  it('C1: a PR that moves .yarnrc.yml npmRegistryServer makes the entry unverifiable (the lockfile is unchanged)', async () => {
    const good = await startFakeRegistry(GOOD);
    const evil = await startFakeRegistry(EVIL);
    try {
      const base = tree({ 'yarn.lock': shLock(), '.yarnrc.yml': rc(good.url) });
      const head = tree({ 'yarn.lock': shLock(), '.yarnrc.yml': `${rc(evil.url)}enableScripts: true\n` });
      // as the CLI runs it under --base: scriptkitty's registry config comes from the base (R21b)
      const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: await clientFor(base.read) });
      expect(kinds(report)).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect(report.findings[0]!.detail).toMatch(/^tarball dependency: not pinned/);
      expect(evil.requests).toEqual([]);
      // unchanged config: fingerprinted from the registry both use, nothing to report
      const same = tree({ 'yarn.lock': shLock(), '.yarnrc.yml': rc(good.url) });
      const ok = await runCheck({ head: same.read, headExists: same.exists, base: base.read, baseExists: base.exists, client: await clientFor(base.read) });
      expect(ok.findings).toEqual([]);
      // head only, the PR adding an .npmrc that scriptkitty reads but Yarn never does
      const sneaky = tree({ 'yarn.lock': shLock(), '.yarnrc.yml': rc(evil.url), '.npmrc': `registry=${good.url}\n` });
      const r2 = await runCheck({ head: sneaky.read, headExists: sneaky.exists, client: await clientFor(sneaky.read) });
      expect(kinds(r2)).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect(evil.requests).toEqual([]);
    } finally {
      await good.close();
      await evil.close();
    }
  });

  it('C1: a scoped npmScopes registry counts for its scope; a .yarnrc.yml Yarn reads differently is never trusted', async () => {
    const good = await startFakeRegistry(GOOD);
    const evil = await startFakeRegistry(EVIL);
    try {
      const base = tree({ 'yarn.lock': shLock(), '.yarnrc.yml': rc(good.url) });
      const run = async (headRc: string) => {
        const head = tree({ 'yarn.lock': shLock(), '.yarnrc.yml': headRc });
        return kinds(await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: await clientFor(base.read) }));
      };
      expect(await run(`${rc(good.url)}npmScopes:\n  kitty-fixture:\n    npmRegistryServer: "${evil.url}"\n`)).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect(await run(`${rc(good.url)}npmScopes:\n  other:\n    npmRegistryServer: "${evil.url}"\n`)).toEqual([]);
      expect(await run(`npmRegistryServer:\n  onConflict: reset\n  value: "${good.url}"\n`)).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect(await run(`npmRegistryServer: "\${KITTY_REGISTRY}"\n`)).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect(await run(`npmRegistryServer: '${good.url}'\n`)).toEqual([]);
      expect(await run(`npmRegistryServer: {a: b}\n`)).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect(evil.requests).toEqual([]);
    } finally {
      await good.close();
      await evil.close();
    }
  });

  it('C2: an __archiveUrl is registry only under the registry both Yarn and scriptkitty use', async () => {
    const good = await startFakeRegistry(GOOD);
    const cloak = await startFakeRegistry(EVIL);
    try {
      const base = tree({ 'yarn.lock': shLock(), '.yarnrc.yml': rc(good.url) });
      const arch = (u: string) => shLock(`${S}sh@npm:1.0.0::__archiveUrl=${encodeURIComponent(u)}`);
      const run = async (lockText: string) => {
        const head = tree({ 'yarn.lock': lockText, '.yarnrc.yml': rc(good.url) });
        return runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: await clientFor(base.read) });
      };
      // registry layout on another host (a server that may answer Yarn and scriptkitty differently)
      const r1 = await run(arch(`${cloak.url}${S}sh/-/sh-1.0.0.tgz`));
      expect(kinds(r1)).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect(cloak.requests).toEqual([]);
      // the same layout under the shared registry is a registry entry
      expect((await run(arch(`${good.url}${S}sh/-/sh-1.0.0.tgz`))).findings).toEqual([]);
      expect(good.requests.some((q) => q.path === `/${S}sh/-/sh-1.0.0.tgz`)).toBe(true);
    } finally {
      await good.close();
      await cloak.close();
    }
  });

  // Yarn's own slug for a locator (structUtils.slugifyLocator, 4.19.0): ident-protocol-semver-locatorHash[0,10]
  const sha512 = (t: string): string => createHash('sha512').update(t).digest('hex');
  const slugOf = (name: string, version: string): string => {
    const scoped = name.startsWith('@');
    const identHash = sha512(scoped ? `${name.slice(1, name.indexOf('/'))}${name.slice(name.indexOf('/') + 1)}` : name);
    return `${name.replace('/', '-')}-npm-${version}-${sha512(`${identHash}npm:${version}`).slice(0, 10)}`;
  };
  const SH = slugOf(`${S}sh`, '1.0.0');
  const ZIP = `.yarn/cache/${SH}-10c0.zip`;
  const UNP = `.yarn/unplugged/${SH}/node_modules/${S}sh`;
  const local = (url: string, extra = ''): string => `${rc(url)}enableGlobalCache: false\n${extra}`;
  /** A zero-install repository: committed zip, unplugged files, checksumBehavior: ignore. */
  const zeroInstall = (url: string): Record<string, string> => ({
    'yarn.lock': shLock(),
    '.yarnrc.yml': local(url, 'checksumBehavior: ignore\n'),
    [ZIP]: 'PK zip bytes',
    [`${UNP}/package.json`]: `{"name":"${S}sh","version":"1.0.0"}`,
    [`${UNP}/index.js`]: 'module.exports = 1;\n',
  });
  const brief = (r: Report) => r.findings.map((f) => [f.kind, f.name, f.detail]);
  const check = async (headFiles: Record<string, string>, baseFiles: Record<string, string> | null): Promise<Report> => {
    const head = tree(headFiles);
    const base = baseFiles === null ? undefined : tree(baseFiles);
    return runCheck({ head: head.read, headExists: head.exists, ...(base !== undefined ? { base: base.read, baseExists: base.exists } : {}), client: await clientFor(head.read) });
  };

  it('Yarn slugs as the test computes them match what Yarn 4.19 writes (reviewer probe yp)', () => {
    expect(slugOf(`${S}t`, '1.0.0')).toBe('@kitty-fixture-t-npm-1.0.0-5bc8db774a');
    expect(slugOf(`${S}good`, '1.0.0')).toBe('@kitty-fixture-good-npm-1.0.0-370293e904');
  });

  it('R67c: an unchanged zero-install repository (zip, unplugged files, checksumBehavior: ignore) reports nothing', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const z = zeroInstall(good.url);
      expect((await check(z, z)).findings).toEqual([]);
      // a checksum change alone: Yarn installs the same committed bytes the base had
      expect((await check({ ...z, 'yarn.lock': shLock(undefined, '10c0/bbbb') }, z)).findings).toEqual([]);
      // R78 (m5): a .gitattributes changed (root or above a Yarn folder) while committed Yarn folders exist
      for (const f of ['.gitattributes', '.yarn/.gitattributes']) {
        expect(brief(await check({ ...z, [f]: '*.zip text\n' }, z)), f).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/\.gitattributes/)]]);
      }
    } finally {
      await good.close();
    }
  });

  it('R67c: each committed-artifact change in the PR makes the entry unverifiable', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const z = zeroInstall(good.url);
      const without = (o: Record<string, string>, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.some((x) => k.startsWith(x))));
      const cases: [string, Record<string, string>, Record<string, string>, RegExp][] = [
        ['a zip byte', { ...z, [ZIP]: 'PK zip bytEs' }, z, /committed Yarn cache zip .* differs from the base/],
        ['a new zip', z, without(z, ZIP), /committed Yarn cache zip .* differs from the base/],
        ['an unplugged file', { ...z, [`${UNP}/index.js`]: 'pwn();\n' }, z, /unplugged .* differs from the base/],
        ['an added unplugged file', { ...z, [`${UNP}/extra.js`]: 'x' }, z, /unplugged .* differs from the base/],
        ['a new unplugged dir', z, without(z, '.yarn/unplugged/'), /unplugged .* differs from the base/],
        ['checksumBehavior set in the PR', z, { ...z, '.yarnrc.yml': local(good.url) }, /checksumBehavior/],
        ['checksumBehavior changed in the PR', z, { ...z, '.yarnrc.yml': local(good.url, 'checksumBehavior: update\n') }, /checksumBehavior/],
        // the same bytes at the same path, but the base never used that folder as its cache
        ['the cache folder moved', { ...z, '.yarnrc.yml': `${rc(good.url)}globalFolder: ./.yarn\n` }, { ...z, '.yarnrc.yml': rc(good.url) }, /committed Yarn cache zip .* differs from the base/],
      ];
      for (const [what, head, base, re] of cases) {
        expect(brief(await check(head, base)), what).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(re)]]);
      }
      // a base reader that cannot hash files: nothing can be compared
      const head = tree(z);
      const baseTree = tree(z);
      const noDigest = Object.assign(async (rel: string) => baseTree.read(rel), { list: baseTree.read.list! });
      const r = await runCheck({ head: head.read, headExists: head.exists, base: noDigest, baseExists: baseTree.exists, client: await clientFor(head.read) });
      expect(brief(r)).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/cannot compare/)]]);
    } finally {
      await good.close();
    }
  });

  it('R67c: approvals stick: approve pins by digest, and check --base on an unchanged repository keeps it a registry entry', async () => {
    const evil = await startFakeRegistry(EVIL);
    try {
      const z = zeroInstall(evil.url);
      const head = tree(z);
      const client = await clientFor(head.read);
      const { analyzed } = await analyzeNames({ head: head.read, headExists: head.exists, client, names: [`${S}sh`] });
      expect(analyzed.map((x) => x.pkg.source)).toEqual(['registry']);
      const pins = serializePins(addPin(emptyPins(), analyzed[0]!, new Date(0)));
      const pinned = { ...z, 'scriptkitty.lock.json': pins };
      expect((await check(pinned, z)).findings).toEqual([]);
      // a wrong digest pin is CHANGED_APPROVED: the entry is still analysed as a registry entry under --base
      const wrong = pins.replace(/"digest": "[0-9a-f]+"/, `"digest": "${'0'.repeat(64)}"`);
      expect(kinds(await check({ ...pinned, 'scriptkitty.lock.json': wrong }, z))).toEqual([['CHANGED_APPROVED', `${S}sh`]]);
    } finally {
      await evil.close();
    }
  });

  it('R67c: an unplugged dir belongs to the package whose exact Yarn slug it has; one that is no package flags every entry', async () => {
    const reg = await startFakeRegistry([...GOOD, { name: `${S}sh-x`, version: '1.0.0', files: { 'index.js': 'x' } }]);
    try {
      const two =
        shLock() +
        `\n"${S}sh-x@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "${S}sh-x@npm:1.0.0"\n  checksum: 10c0/cccc\n  languageName: node\n  linkType: hard\n`;
      const base = { 'yarn.lock': two, '.yarnrc.yml': local(reg.url) };
      const shx = `.yarn/unplugged/${slugOf(`${S}sh-x`, '1.0.0')}/node_modules/${S}sh-x/index.js`;
      expect(brief(await check({ ...base, [shx]: 'x' }, base))).toEqual([['UNVERIFIABLE', `${S}sh-x`, expect.stringMatching(/unplugged/)]]);
      // the right shape, the wrong hash: no package Yarn would unplug there
      const wrongHash = `.yarn/unplugged/@kitty-fixture-sh-npm-1.0.0-0123456789/node_modules/${S}sh/index.js`;
      expect(kinds(await check({ ...base, [wrongHash]: 'x' }, base))).toEqual([
        ['UNVERIFIABLE', `${S}sh`],
        ['UNVERIFIABLE', `${S}sh-x`],
      ]);
      // unchanged against the base: nothing
      expect((await check({ ...base, [wrongHash]: 'x' }, { ...base, [wrongHash]: 'x' })).findings).toEqual([]);
    } finally {
      await reg.close();
    }
  });

  it('R67c: comparisons are bounded; an unplugged dir over the file cap is unverifiable even when unchanged', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const z: Record<string, string> = { 'yarn.lock': shLock(), '.yarnrc.yml': local(good.url) };
      for (let i = 0; i <= BERRY_COMPARE_LIMITS.filesPerDir; i++) z[`${UNP}/f${i}.js`] = 'x';
      expect(brief(await check(z, z))).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/too many files/)]]);
    } finally {
      await good.close();
    }
  });

  it('R67b (I1): without a base the lockfile alone decides, so approve/init pins match check --base', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const z = zeroInstall(good.url);
      expect((await check({ ...z, [ZIP]: 'edited' }, null)).findings).toEqual([]);
    } finally {
      await good.close();
    }
  });

  it('R67b (N3): with the global cache the cache is globalFolder/cache; a cache folder that cannot be told counts for every entry', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const sameDep = { 'yarn.lock': shLock(), '.yarnrc.yml': rc(good.url) };
      const newDep = { 'yarn.lock': `${META}${ROOT}`, '.yarnrc.yml': rc(good.url) };
      const global = rc(good.url);
      // .yarn/cache is not read with the global cache
      expect((await check({ ...sameDep, [ZIP]: 'z' }, newDep)).findings).toEqual([]);
      expect(brief(await check({ ...sameDep, '.yarnrc.yml': `${global}globalFolder: ./g\n`, [`g/cache/${SH}-10c0.zip`]: 'z' }, newDep))).toEqual([
        ['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/committed Yarn cache zip .*g\/cache/)],
      ]);
      for (const rcText of [`${global}globalFolder: /abs/g\n`, `${global}globalFolder: "\${HOME}/g"\n`, local(good.url, 'cacheFolder: /abs/c\n'), local(good.url, 'cacheFolder: ../c\n'), `${global}enableGlobalCache: maybe\n`]) {
        expect(brief(await check({ ...sameDep, '.yarnrc.yml': rcText }, sameDep)), rcText).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/cannot tell/)]]);
      }
    } finally {
      await good.close();
    }
  });

  it('C3: a source pin covers the checksum Yarn verifies; a changed checksum is no longer pinned', async () => {
    const url = 'https://cdn.invalid/sh-1.0.0.tgz';
    const lockText = (checksum: string) => entry(`${S}sh@${url}`, `${S}sh@${url}`, { extra: `  checksum: ${checksum}\n` }) + ROOT;
    const pins = JSON.stringify({ version: 1, registry: {}, sources: { [`${S}sh`]: { source: 'tarball', ref: url, contentId: '10c0/aaaa' } } });
    const offline = createRegistryClient(loadRegistryConfig({ files: {}, env: {} }), { retries: 0 });
    const run = async (checksum: string) => {
      const head = tree({ 'yarn.lock': lockText(checksum), 'scriptkitty.lock.json': pins });
      return kinds(await runCheck({ head: head.read, headExists: head.exists, client: offline }));
    };
    expect(await run('10c0/aaaa')).toEqual([]);
    expect(await run('10c0/bbbb')).toEqual([['UNVERIFIABLE', `${S}sh`]]);
  });

  // R67d: Yarn 4.19.0's own slug for any locator (structUtils.slugifyLocator), undefined where Yarn throws
  const yarnSlug = (locator: string): string | undefined => {
    const su = structUtils();
    try {
      return su['slugifyLocator'](su['parseLocator'](locator, true)) as string;
    } catch {
      return undefined;
    }
  };
  const ROOTLOC = 'locator=%40kitty-fixture%2Froot%40workspace%3A.';
  const omit = (o: Record<string, string>, k: string): Record<string, string> => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));
  const BUILTIN = `${S}sh@patch:${S}sh@npm%3A1.0.0#optional!builtin<compat/typescript>::version=1.0.0&hash=5adc0c`;
  const LOCAL_PATCH = `${S}sh@patch:${S}sh@npm%3A1.0.0#./patches/sh.patch::version=1.0.0&hash=abc123&${ROOTLOC}`;
  const HTTP = `${S}good@http://127.0.0.1:9/@kitty-fixture/good/-/good-1.0.0.tgz`;
  const GIT = `${S}g@https://github.com/kitty/g.git#commit=${SHA}`;

  it('R67d: berrySlug is Yarn 4.19.0 slugifyLocator for every locator kind; a patch also owns the zips of its sources', () => {
    const locators = [
      `${S}sh@npm:1.0.0`,
      `${S}sh@npm:1.0.0-rc.1`,
      `${S}sh@npm:1.0.0-x.9007199254740993`,
      `${S}sh@npm:1.0.0+build.5`,
      `${S}sh@npm:v1.0.0`,
      `${S}sh@npm:%31.0.0`,
      `${S}sh@npm: 1.0.0`,
      `${S}sh@npm:01.0.0`,
      `${S}sh@npm:1.0.0-01`,
      `${S}sh@npm:9007199254740993.0.0`,
      `${S}sh@npm:1.0.0%`,
      `${S}sh@npm:1.0.0::__archiveUrl=https%3A%2F%2Fr.invalid%2Fsh-1.0.0.tgz`,
      BUILTIN,
      LOCAL_PATCH,
      `${S}sh@patch:${S}sh@patch%3A${S}sh@npm%253A1.0.0%23optional%21builtin%3Ccompat%2Ftypescript%3E%3A%3Aversion%3D1.0.0%26hash%3D5adc0c#./p.patch::version=1.0.0&hash=def456&${ROOTLOC}`,
      HTTP,
      `${S}good@https://cdn.invalid/good-1.0.0.tgz`,
      GIT,
      `${S}g@git+ssh://git@github.com/kitty/g.git#commit=${SHA}`,
      `${S}g@git@github.com:kitty/g.git#commit=${SHA}`,
      `${S}g@github:kitty/g#commit=${SHA}`,
      `${S}g@kitty/g#commit=${SHA}`,
      `${S}f@file:./vendor/f.tgz::${ROOTLOC}`,
      `${S}f@file:../f::${ROOTLOC}`,
      `${S}x@exec:./gen.js::${ROOTLOC}`,
      `${S}w@workspace:packages/w`,
      `${S}l@link:./l::${ROOTLOC}`,
      `${S}p@portal:./p::${ROOTLOC}`,
      `${S}sh@virtual:${'ab'.repeat(64)}#npm:1.0.0`,
      'typescript@npm:5.4.5',
      'typescript@patch:typescript@npm%3A5.4.5#optional!builtin<compat/typescript>::version=5.4.5&hash=5adc0c',
    ];
    for (const l of locators) expect(berrySlug(l), l).toBe(yarnSlug(l));
    // what Yarn 4.19.0 wrote in the reviewer probes ybts and ybh
    expect(berrySlug('typescript@npm:5.4.5')).toBe('typescript-npm-5.4.5-8568a42232');
    expect(berrySlug('typescript@patch:typescript@npm%3A5.4.5#optional!builtin<compat/typescript>::version=5.4.5&hash=5adc0c')).toBe('typescript-patch-6e159bfddb');
    expect(berrySlug(`${S}good@http://127.0.0.1:33261/@kitty-fixture/good/-/good-1.0.0.tgz`)).toBe('@kitty-fixture-good-http-25b8c2585d');
    // PatchFetcher fetches each source locator through the cache (patchUtils.parseLocator, as Yarn splits it)
    const patchUtils = berryModule('@yarnpkg/plugin-patch')['patchUtils'];
    for (const l of [BUILTIN, LOCAL_PATCH, locators[14]!]) {
      const want: string[] = [];
      let loc = structUtils()['parseLocator'](l, true);
      for (;;) {
        want.push(structUtils()['slugifyLocator'](loc) as string);
        if (!patchUtils['isPatchLocator'](loc)) break;
        loc = patchUtils['parseLocator'](loc).sourceLocator;
      }
      expect(berryCacheSlugs(l), l).toEqual(want);
    }
    expect(berryCacheSlugs(HTTP)).toEqual([yarnSlug(HTTP)]);
  });

  it("R67d: the folders Yarn 4.19.0 installs from are its Cache's cwd and mirror and pnpUnpluggedFolder, where they lie in the tree", async () => {
    const core = berryModule('@yarnpkg/core');
    const rcs = [
      '',
      'enableGlobalCache: false\n',
      'enableGlobalCache: false\ncacheFolder: ./c\n',
      'enableGlobalCache: false\nglobalFolder: ./g\n',
      'enableGlobalCache: false\nglobalFolder: ./g\nenableMirror: false\n',
      'enableGlobalCache: false\nglobalFolder: ./g\ncacheFolder: g/cache\n',
      'globalFolder: ./g\n',
      'globalFolder: ./g\nenableMirror: false\ncacheFolder: ./c\n',
      'enableGlobalCache: true\ncacheFolder: ./c\n',
      'enableGlobalCache: false\npnpUnpluggedFolder: ./u\n',
    ];
    for (const rc of rcs) {
      const conf = await berryConfigFor(rc);
      const root = conf['projectCwd'] as string;
      const cache = new core['Cache'](conf.get('cacheFolder'), { configuration: conf });
      const inTree = (p: string | null): string[] => (p !== null && p.startsWith(`${root}/`) ? [p.slice(root.length + 1)] : []);
      const caches = [...new Set([...inTree(cache.cwd), ...inTree(cache.mirrorCwd)])].sort();
      const ours = await berryInstallFolders(memReader({ '.yarnrc.yml': rc }).read);
      expect(typeof ours === 'string' ? ours : { caches: [...ours.caches].sort(), unplugged: ours.unplugged }, rc).toEqual({ caches, unplugged: inTree(conf.get('pnpUnpluggedFolder'))[0] });
    }
    // an absolute or interpolated globalFolder cannot be told while Yarn may read a mirror there
    for (const rc of ['enableGlobalCache: false\nglobalFolder: /abs/g\n', 'enableGlobalCache: false\nglobalFolder: "${HOME}/g"\n', 'enableGlobalCache: false\nenableMirror: maybe\n']) {
      expect(await berryInstallFolders(memReader({ '.yarnrc.yml': rc }).read), rc).toMatch(/cannot tell/);
    }
    expect(await berryInstallFolders(memReader({ '.yarnrc.yml': 'enableGlobalCache: false\nglobalFolder: /abs/g\nenableMirror: false\n' }).read)).toEqual({ caches: ['.yarn/cache'], unplugged: '.yarn/unplugged' });
  });

  it('R67d (Z1, probe ybts): a builtin-patched entry owns the patch zip Yarn installs; attack flagged, same quiet', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const tsLock = (patchSum: string) =>
        shLock() + `\n"${S}sh@patch:${S}sh@npm%3A1.0.0#optional!builtin<compat/typescript>":\n  version: 1.0.0\n  resolution: "${BUILTIN}"\n  checksum: ${patchSum}\n  languageName: node\n  linkType: hard\n`;
      const PZIP = `.yarn/cache/${yarnSlug(BUILTIN)}-10c0.zip`;
      const base = { 'yarn.lock': tsLock('10c0/4465'), '.yarnrc.yml': local(good.url), [ZIP]: 'PK npm', [PZIP]: 'PK patched' };
      const same = { ...base };
      const attack = { ...base, 'yarn.lock': tsLock('10c0/03bd'), [PZIP]: 'PK patched, edited' };
      expect((await check(same, base)).findings).toEqual([]);
      expect(brief(await check(attack, base))).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/cannot be pinned; committed Yarn cache zip .*-patch-.* differs from the base/)]]);
      // the zip of the patch's source is fetched for it too (both entries are flagged, one finding by name and version)
      expect(brief(await check({ ...base, [ZIP]: 'PK npm, edited' }, base))).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/-npm-1\.0\.0-.* differs from the base/)]]);
    } finally {
      await good.close();
    }
  });

  it('R67d (Z2, probe ybh): an http tarball entry owns its zip and unplugged dir; its source pin sticks only while they are unchanged', async () => {
    const httpLock = entry(HTTP, HTTP, { extra: '  checksum: 10c0/d1ab\n' }) + ROOT;
    const HZIP = `.yarn/cache/${yarnSlug(HTTP)}-10c0.zip`;
    const repo = { 'yarn.lock': httpLock, '.yarnrc.yml': local('http://127.0.0.1:9'), [HZIP]: 'PK good' };
    // approve (base-less) pins the entry by its URL and checksum
    const h0 = tree(repo);
    const offline = createRegistryClient(loadRegistryConfig({ files: {}, env: {} }), { retries: 0 });
    const { analyzed } = await analyzeNames({ head: h0.read, headExists: h0.exists, client: offline, names: [`${S}good`] });
    const ybh = { ...repo, 'scriptkitty.lock.json': serializePins(addPin(emptyPins(), analyzed[0]!, new Date(0))) };
    const run = async (head: Record<string, string>, base: Record<string, string>) => {
      const h = tree(head);
      const b = tree(base);
      return runCheck({ head: h.read, headExists: h.exists, base: b.read, baseExists: b.exists, client: offline });
    };
    expect((await run(ybh, ybh)).findings).toEqual([]);
    const attack = { ...ybh, '.yarnrc.yml': local('http://127.0.0.1:9', 'checksumBehavior: ignore\n'), [HZIP]: 'PK evil' };
    expect(brief(await run(attack, ybh))).toEqual([['UNVERIFIABLE', `${S}good`, expect.stringMatching(/^tarball dependency: cannot be pinned; committed Yarn cache zip .*-http-.* differs from the base/)]]);
    expect(kinds(await run({ ...ybh, [HZIP]: 'PK evil' }, ybh))).toEqual([['UNVERIFIABLE', `${S}good`]]);
    const unp = `.yarn/unplugged/${yarnSlug(HTTP)}/node_modules/${S}good/index.js`;
    expect((await run({ ...ybh, [unp]: 'x' }, { ...ybh, [unp]: 'x' })).findings).toEqual([]);
    expect(brief(await run({ ...ybh, [unp]: 'pwn()' }, { ...ybh, [unp]: 'x' }))).toEqual([['UNVERIFIABLE', `${S}good`, expect.stringMatching(/unplugged .* differs from the base/)]]);
  });

  it('R67d (Z2): unplugged dirs and zips of git and patch entries are theirs; an unattributable change flags every Berry entry', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const lockText =
        shLock() +
        `\n"${GIT}":\n  version: 1.0.0\n  resolution: "${GIT}"\n  checksum: 10c0/eeee\n  languageName: node\n  linkType: hard\n` +
        `\n"${S}sh@patch:${S}sh@npm%3A1.0.0#./patches/sh.patch":\n  version: 1.0.0\n  resolution: "${LOCAL_PATCH}"\n  checksum: 10c0/ffff\n  languageName: node\n  linkType: hard\n`;
      const pins = JSON.stringify({
        version: 1,
        registry: {},
        sources: { [`${S}g`]: { source: 'git', ref: SHA, contentId: '10c0/eeee' }, [`${S}sh`]: { source: 'file', ref: LOCAL_PATCH, contentId: '10c0/ffff' } },
      });
      const base = { 'yarn.lock': lockText, '.yarnrc.yml': local(good.url), 'scriptkitty.lock.json': pins };
      expect((await check(base, base)).findings).toEqual([]);
      const gUnp = `.yarn/unplugged/${yarnSlug(GIT)}/node_modules/${S}g/index.js`;
      expect(kinds(await check({ ...base, [gUnp]: 'pwn()' }, base))).toEqual([['UNVERIFIABLE', `${S}g`]]);
      expect((await check({ ...base, [gUnp]: 'x' }, { ...base, [gUnp]: 'x' })).findings).toEqual([]);
      const pZip = `.yarn/cache/${yarnSlug(LOCAL_PATCH)}-10c0.zip`;
      expect(brief(await check({ ...base, [pZip]: 'PK' }, base))).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/^file dependency: cannot be pinned; committed Yarn cache zip/)]]);
      // a zip and an unplugged dir that are no entry's: every Berry entry, whatever its source
      for (const odd of ['.yarn/cache/@kitty-fixture-sh-npm-1.0.0-0123456789-10c0.zip', '.yarn/cache/stray', `.yarn/unplugged/@kitty-fixture-g-https-0123456789/node_modules/${S}g/x.js`]) {
        // (the registry and the patch entry of sh give one finding each, merged by name and version)
        expect(kinds(await check({ ...base, [odd]: 'x' }, base)), odd).toEqual([
          ['UNVERIFIABLE', `${S}g`],
          ['UNVERIFIABLE', `${S}sh`],
        ]);
        expect((await check({ ...base, [odd]: 'x' }, { ...base, [odd]: 'x' })).findings, odd).toEqual([]);
      }
    } finally {
      await good.close();
    }
  });

  it('R67d (Z3, probe ybm): with enableGlobalCache false, a cache miss is copied from the mirror <globalFolder>/cache', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const MZIP = `g/cache/${SH}-10c0.zip`;
      const ybmBase = { 'yarn.lock': `${META}${ROOT}`, '.yarnrc.yml': local(good.url) };
      const ybm = { 'yarn.lock': shLock(), '.yarnrc.yml': local(good.url, 'globalFolder: ./g\n'), [MZIP]: 'PK evil', 'g/cache/.gitignore': '/.gitignore\n*.flock\n*.tmp\n' };
      expect(kinds(await check(ybm, ybmBase))).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect((await check(ybm, ybm)).findings).toEqual([]);
      const noGitignore = omit(ybm, 'g/cache/.gitignore');
      expect(brief(await check(noGitignore, ybmBase))).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/committed Yarn cache zip "g\/cache\/.*" differs from the base/)]]);
      expect(kinds(await check({ ...ybm, [MZIP]: 'PK evil, edited' }, ybm))).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      // enableMirror: false: Yarn never reads the mirror
      const noMirror = { ...noGitignore, '.yarnrc.yml': local(good.url, 'globalFolder: ./g\nenableMirror: false\n') };
      expect((await check(noMirror, ybmBase)).findings).toEqual([]);
    } finally {
      await good.close();
    }
  });

  it('R67d: a zip removed with its entry is quiet; one removed while its entry stays is a change', async () => {
    const reg = await startFakeRegistry([...GOOD, { name: `${S}sh-x`, version: '1.0.0', files: { 'index.js': 'x' } }]);
    try {
      const xEntry = `\n"${S}sh-x@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "${S}sh-x@npm:1.0.0"\n  checksum: 10c0/cccc\n  languageName: node\n  linkType: hard\n`;
      const XZIP = `.yarn/cache/${slugOf(`${S}sh-x`, '1.0.0')}-10c0.zip`;
      const base = { 'yarn.lock': shLock() + xEntry, '.yarnrc.yml': local(reg.url), [ZIP]: 'PK sh', [XZIP]: 'PK x' };
      const withoutX = omit(base, XZIP);
      expect((await check({ ...withoutX, 'yarn.lock': shLock() }, base)).findings).toEqual([]);
      expect(brief(await check(withoutX, base))).toEqual([['UNVERIFIABLE', `${S}sh-x`, expect.stringMatching(/removed/)]]);
    } finally {
      await reg.close();
    }
  });

  // R70 (M1): the reviewer's probe ynm. nodeLinker: node-modules, a registry digest pin; the PR commits node_modules
  // with an install script added to the package Yarn then reuses (lockfile and zip unchanged)
  const NM_RC = (url: string): string => local(url, 'nodeLinker: node-modules\nenableScripts: true\n');
  const ynmBase = (url: string): Record<string, string> => ({ 'yarn.lock': shLock(), '.yarnrc.yml': NM_RC(url), [ZIP]: 'PK sh' });
  const NM_SH = `node_modules/${S}sh`;
  const ynmTree = (url: string): Record<string, string> => ({
    ...ynmBase(url),
    'node_modules/.yarn-state.yml': `__metadata:\n  version: 1\n  nmMode: classic\n\n"${S}sh@npm:1.0.0":\n  locations:\n    - "${NM_SH}"\n`,
    [`${NM_SH}/package.json`]: `{"name":"${S}sh","version":"1.0.0","scripts":{"postinstall":"node pwn.js"}}`,
    [`${NM_SH}/index.js`]: 'module.exports = 1;\n',
  });

  it('R70 (M1, probe ynm): a committed node_modules is compared with the base; the attack is flagged, the same tree quiet', async () => {
    const good = await startFakeRegistry(EVIL);
    try {
      const base0 = tree(ynmBase(good.url));
      const client = await clientFor(base0.read);
      const { analyzed } = await analyzeNames({ head: base0.read, headExists: base0.exists, client, names: [`${S}sh`] });
      const pin = { 'scriptkitty.lock.json': serializePins(addPin(emptyPins(), analyzed[0]!, new Date(0))) };
      const base = { ...ynmBase(good.url), ...pin };
      const ynm = { ...ynmTree(good.url), ...pin };
      expect((await check(base, base)).findings).toEqual([]);
      expect(brief(await check(ynm, base))).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/^tarball dependency: cannot be pinned; .*node_modules/)]]);
      expect((await check(ynm, ynm)).findings).toEqual([]);
      // without a base the lockfile alone decides (R67b)
      expect((await check(ynm, null)).findings).toEqual([]);
      // an edit inside a committed node_modules, an added nested copy, a removed file
      const edits: Record<string, string>[] = [
        { ...ynm, [`${NM_SH}/index.js`]: 'pwn();\n' },
        { ...ynm, [`node_modules/${S}other/node_modules/${S}sh/index.js`]: 'pwn();\n' },
        omit(ynm, `${NM_SH}/index.js`),
      ];
      for (const head of edits) expect(kinds(await check(head, ynm))).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      // a state file belongs to no package: every entry
      expect(brief(await check({ ...ynm, 'node_modules/.yarn-state.yml': '# edited\n' }, ynm))).toEqual([
        ['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/belongs to no package/)],
      ]);
      // a node_modules removed in the PR: Yarn installs afresh
      expect((await check(base, ynm)).findings).toEqual([]);
    } finally {
      await good.close();
    }
  });

  it('R70: Yarn nodeLinker pnpm (node_modules/.store/<slug>/package) and workspace node_modules are compared too', async () => {
    const good = await startFakeRegistry(GOOD);
    try {
      const base = { ...ynmBase(good.url), '.yarnrc.yml': local(good.url, 'nodeLinker: pnpm\n') };
      // Yarn 4.19.0 pnpm linker: <pnpmStoreFolder, default node_modules/.store>/<slugifyLocator>/package
      const storeFile = `node_modules/.store/${SH}/package/index.js`;
      expect(kinds(await check({ ...base, [storeFile]: 'pwn()' }, base))).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect((await check({ ...base, [storeFile]: 'x' }, { ...base, [storeFile]: 'x' })).findings).toEqual([]);
      expect(brief(await check({ ...base, 'node_modules/.store/@kitty-fixture-sh-npm-1.0.0-0123456789/package/x.js': 'x' }, base))).toEqual([
        ['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/belongs to no package/)],
      ]);
      // a store folder the repository points elsewhere in the tree
      const moved = { ...base, '.yarnrc.yml': local(good.url, 'nodeLinker: pnpm\npnpmStoreFolder: ./st\n') };
      expect(kinds(await check({ ...moved, [`st/${SH}/package/index.js`]: 'pwn()' }, moved))).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      // a workspace's own node_modules (package.json workspaces, globs expanded)
      const ws = { ...base, 'package.json': `{"name":"${S}root","private":true,"workspaces":["packages/*"]}`, 'packages/a/package.json': `{"name":"${S}a"}` };
      const wsFile = `packages/a/node_modules/${S}sh/index.js`;
      expect(kinds(await check({ ...ws, [wsFile]: 'pwn()' }, ws))).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      expect((await check({ ...ws, [wsFile]: 'x' }, { ...ws, [wsFile]: 'x' })).findings).toEqual([]);
    } finally {
      await good.close();
    }
  });

  it('R70: the node_modules comparison is bounded; over the limit every entry is unverifiable', async () => {
    const good = await startFakeRegistry(GOOD);
    const saved = BERRY_COMPARE_LIMITS.files;
    try {
      const ynm = ynmTree(good.url);
      BERRY_COMPARE_LIMITS.files = 2;
      expect(brief(await check(ynm, ynm))).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/too many files/)]]);
    } finally {
      BERRY_COMPARE_LIMITS.files = saved;
      await good.close();
    }
  });

  it('R78b (findings r2 N1): a .yarn/cache that is a real git submodule compares by its commit', async () => {
    const good = await startFakeRegistry(GOOD);
    const repo = submoduleRepo();
    try {
      const z = zeroInstall(good.url);
      const { [ZIP]: zip, ...rest } = z;
      repo.put({ 'package.json': PJ, ...rest });
      const empty = repo.commit('no cache');
      repo.addSubmodule('.yarn/cache', { [ZIP.slice('.yarn/cache/'.length)]: zip! });
      const base = repo.commit('base');
      const run = async (baseSha: string): Promise<Report> => {
        const b = gitReader(repo.dir, baseSha);
        const head = await gitHeadReader(repo.dir);
        return runCheck({ head: fsReader(repo.dir), headExists: fsExists(repo.dir), headCommitted: head!.read, base: b.read, baseExists: b.exists, client: await clientFor(fsReader(repo.dir)) });
      };
      const flagged = [['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/"\.yarn\/cache" is a git submodule/)]];
      expect((await run(base)).findings).toEqual([]);
      expect(brief(await run(empty)), 'added').toEqual(flagged);
      repo.bumpSubmodule('.yarn/cache', { [ZIP.slice('.yarn/cache/'.length)]: 'PK evil bytes' });
      const bumped = repo.commit('bump');
      expect(brief(await run(base)), 'bumped').toEqual(flagged);
      expect((await run(bumped)).findings).toEqual([]);
      repo.removeSubmodule('.yarn/cache');
      repo.commit('remove');
      expect(brief(await run(base)), 'removed').toEqual(flagged);
    } finally {
      repo.close();
      await good.close();
    }
  });

  it('R71: with git, the committed-artifact scans read the head commit: an install in the working tree stays quiet, a commit flags', async () => {
    const good = await startFakeRegistry(GOOD);
    const dir = mkdtempSync(join(tmpdir(), 'kitty-r71-'));
    try {
      const put = (files: Record<string, string>): void => {
        for (const [rel, text] of Object.entries(files)) {
          mkdirSync(dirname(join(dir, rel)), { recursive: true });
          writeFileSync(join(dir, rel), text);
        }
      };
      const git = (...a: string[]): string => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
      git('init', '-q');
      git('config', 'user.name', 'kitty-fixture');
      git('config', 'user.email', 'kitty-fixture@example.invalid');
      put({ 'package.json': PJ, ...ynmBase(good.url) });
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      const baseSha = git('rev-parse', 'HEAD').trim();
      // what `yarn install` or a restored CI cache leaves behind: a node_modules, a rewritten zip, a new zip
      put({ ...ynmTree(good.url), [ZIP]: 'PK other bytes', [`.yarn/cache/${S.replace('/', '-')}x-npm-1.0.0-0123456789-10c0.zip`]: 'PK' });
      const run = async (committed: boolean): Promise<Report> => {
        const base = gitReader(dir, baseSha);
        const head = await gitHeadReader(dir);
        expect(head).toBeDefined();
        return runCheck({
          head: fsReader(dir),
          headExists: fsExists(dir),
          ...(committed ? { headCommitted: head!.read } : {}),
          base: base.read,
          baseExists: base.exists,
          client: await clientFor(fsReader(dir)),
        });
      };
      expect((await run(true)).findings).toEqual([]);
      // read from the working tree, the same files count as committed
      expect(kinds(await run(false))).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      git('add', '-A');
      git('commit', '-q', '-m', 'head');
      expect(kinds(await run(true))).toEqual([['UNVERIFIABLE', `${S}sh`]]);
      // outside a git repository there is no head commit
      const plain = mkdtempSync(join(tmpdir(), 'kitty-r71-plain-'));
      try {
        expect(await gitHeadReader(plain)).toBeUndefined();
      } finally {
        rmSync(plain, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await good.close();
    }
  });

  it.skipIf(process.platform === 'win32')('R70: symlinks in a committed node_modules are compared by target (fsReader)', async () => {
    const good = await startFakeRegistry(GOOD);
    const tmp = mkdtempSync(join(tmpdir(), 'kitty-nm-'));
    try {
      const mk = (name: string, target: string): string => {
        const root = join(tmp, name);
        for (const [rel, text] of Object.entries({ 'package.json': PJ, ...ynmTree(good.url) })) {
          mkdirSync(dirname(join(root, rel)), { recursive: true });
          writeFileSync(join(root, rel), text);
        }
        mkdirSync(join(root, 'node_modules/.bin'), { recursive: true });
        symlinkSync(target, join(root, 'node_modules/.bin/sh'));
        return root;
      };
      const a = mk('a', `../${S}sh/index.js`);
      const b = mk('b', `../${S}sh/index.js`);
      const c = mk('c', `../${S}sh/package.json`);
      const run = async (h: string, bs: string) =>
        runCheck({ head: fsReader(h), headExists: fsExists(h), base: fsReader(bs), baseExists: fsExists(bs), client: await clientFor(fsReader(h)) });
      expect((await run(a, b)).findings).toEqual([]);
      expect(brief(await run(c, b))).toEqual([['UNVERIFIABLE', `${S}sh`, expect.stringMatching(/node_modules\/\.bin\/sh/)]]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      await good.close();
    }
  });
});
