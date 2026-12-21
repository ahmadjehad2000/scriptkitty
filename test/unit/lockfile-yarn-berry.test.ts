import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readApprovals } from '../../src/approvals/index.js';
import { parseYarnBerryApprovals } from '../../src/approvals/yarn.js';
import { runCheck } from '../../src/core/engine.js';
import { UsageError, type Report } from '../../src/core/model.js';
import { detectLockfiles, registeredAdapters } from '../../src/lockfiles/detect.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { yarnBerryAdapter } from '../../src/lockfiles/yarn-berry.js';
import { yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';
import { createRegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfig } from '../../src/registry/config.js';
import { renderMarkdown } from '../../src/report/markdown.js';
import { renderText } from '../../src/report/text.js';
import { startFakeRegistry } from '../fake-registry/server.js';
import { regenerateBerryLockfile } from '../fixtures/yarn-berry/regen.js';
import { berryBuildAllowed, berryFetcher, berryRead } from '../helpers/berry-oracle.js';
import { memReader } from '../helpers/npm-project.js';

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
      { n: `${S}q`, v: '2.0.0', s: 'file', r: `${S}q@patch:${S}q@npm%3A2.0.0#optional!builtin<compat/q>::version=2.0.0&hash=a1b2c3`, c: undefined, h: 'unknown' },
      { n: `${S}root`, v: '0.0.0-use.local', s: 'workspace', r: 'workspace:.', c: undefined, h: 'unknown' },
      { n: `${S}tgz`, v: '1.0.0', s: 'file', r: `file:./local/t-1.0.0.tgz#./local/t-1.0.0.tgz::hash=7d9148&locator=%40kitty-fixture%2Froot%40workspace%3A.`, c: undefined, h: 'unknown' },
      { n: `${S}ws`, v: '0.0.0-use.local', s: 'workspace', r: 'workspace:packages/ws', c: undefined, h: 'unknown' },
      // the patched q's base has no entry of its own: PatchFetcher still downloads it
      { n: `${S}q`, v: '2.0.0', s: 'registry', r: undefined, c: undefined, h: 'unknown' },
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
      const want = { registry: ['NpmSemverFetcher', 'NpmHttpFetcher'], tarball: ['NpmHttpFetcher', 'TarballHttpFetcher'], git: ['GitFetcher'], file: ['FileFetcher', 'TarballFileFetcher', 'ExecFetcher', 'PatchFetcher'], link: ['LinkFetcher', 'PortalFetcher'], workspace: ['WorkspaceFetcher'] }[p.source];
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
      err(reg().replace('  languageName', '  optionalDependencies:\n    y: "npm:1"\n  languageName'), /unknown field "optionalDependencies"/);
      err(reg().replace('  languageName', '  dependencies: x\n  languageName'), /invalid "dependencies"/);
      err(reg().replace('  languageName', '  dependenciesMeta:\n    y: x\n  languageName'), /invalid "dependenciesMeta"/);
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
    it('linear time on adversarial input (Yarn\'s own isGitUrl and key-split regexes are quadratic)', () => {
      const n = 200_000;
      const cases = [
        entry(`${S}x@npm:^1.0.0`, `${S}x@https:${'/'.repeat(n)}x`),
        entry(`${S}x@npm:^1.0.0`, `${S}x@git@${'/'.repeat(n)}x`),
        entry(`${S}x@npm:^1.0.0${' '.repeat(n)}x`, `${S}x@npm:1.0.0`),
        entry(`${S}x@npm:${'1 '.repeat(n / 2)}!`, `${S}x@npm:1.0.0`),
        `__metadata${' '.repeat(n)}x\n`,
        `${'#\n'.repeat(n / 2)}${META}`,
      ];
      for (const c of cases) {
        const t = performance.now();
        try {
          yarnBerryAdapter.accepts!(c);
          parse(c);
        } catch (e) {
          expect(e).toBeInstanceOf(LockfileError);
        }
        expect(performance.now() - t, c.slice(0, 40)).toBeLessThan(1500);
      }
    });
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
      tool: { name: 'scriptkitty', version: '0.1.0' },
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
      const m = memReader({ 'package.json': `{"name":"${S}root","packageManager":"yarn@4.19.0"}`, 'yarn.lock': text });
      const client = createRegistryClient(loadRegistryConfig({ files: { npmrc: [`registry=${r.url}`] }, env: {} }), { retries: 0 });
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
