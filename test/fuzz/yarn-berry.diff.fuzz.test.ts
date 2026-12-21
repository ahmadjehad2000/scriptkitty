import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseYarnBerryApprovals } from '../../src/approvals/yarn.js';
import { resolveEffectiveRegistries } from '../../src/core/engine.js';
import type { ResolvedPackage } from '../../src/core/model.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { berryDescriptorKinds, berryIsGitUrl, berryLocatorKind, yarnBerryAdapter } from '../../src/lockfiles/yarn-berry.js';
import type { RegistryClient } from '../../src/registry/client.js';
import { pmRegistryFor } from '../../src/registry/effective.js';
import { parseStrictYaml } from '../../src/util/yamlstrict.js';
import {
  BERRY_LEGACY_V1,
  berryConfigFor,
  berryFetcher,
  berryFetchUrl,
  berryModule,
  berryParseSyml,
  berryPatchVisitorUnchanged,
  berryRead,
  berryResolver,
  structUtils,
} from '../helpers/berry-oracle.js';
import { memReader } from '../helpers/npm-project.js';

// Differential oracle: Yarn 4.19.0's own code (@yarnpkg/cli-dist). Whenever the adapter accepts a yarn.lock,
// Yarn reads it with js-yaml (never its legacy parser), to the same entries, and fetches each entry's locator
// with the fetcher the adapter's classification stands for; each key descriptor is one Yarn resolves there.
// I3: after the engine's R57 step (with a .yarnrc.yml Yarn itself loads, and scriptkitty's registry), every
// entry left as `registry` is one Yarn downloads from under scriptkitty's registry, a reclassified one carries
// the URL Yarn downloads, and the content id is the checksum Yarn stores and verifies (R58).

const S = '@kitty-fixture/';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const FETCHERS: Record<ResolvedPackage['source'], string[]> = {
  // PatchFetcher: only a builtin-only patch (R56a), checked below
  registry: ['NpmSemverFetcher', 'NpmHttpFetcher', 'PatchFetcher'],
  // R57 reclassifies registry entries Yarn fetches from elsewhere
  tarball: ['NpmHttpFetcher', 'TarballHttpFetcher', 'NpmSemverFetcher', 'PatchFetcher'],
  git: ['GitFetcher'],
  file: ['FileFetcher', 'TarballFileFetcher', 'ExecFetcher', 'PatchFetcher'],
  link: ['LinkFetcher', 'PortalFetcher'],
  workspace: ['WorkspaceFetcher'],
};
const KIND_FETCHERS: Record<string, string[]> = {
  workspace: ['WorkspaceFetcher'],
  exec: ['ExecFetcher'],
  file: ['FileFetcher', 'TarballFileFetcher'],
  git: ['GitFetcher'],
  http: ['TarballHttpFetcher'],
  link: ['LinkFetcher'],
  portal: ['PortalFetcher'],
  npm: ['NpmSemverFetcher', 'NpmHttpFetcher'],
  patch: ['PatchFetcher'],
};
const KIND_RESOLVERS: Record<string, string[]> = {
  workspace: ['WorkspaceResolver'],
  exec: ['ExecResolver'],
  file: ['FileResolver', 'TarballFileResolver'],
  git: ['GitResolver'],
  http: ['TarballHttpResolver'],
  link: ['LinkResolver'],
  portal: ['PortalResolver'],
  npm: ['NpmSemverResolver', 'NpmTagResolver'],
  patch: ['PatchResolver'],
};

const name = fc.constantFrom(`${S}x`, `${S}y`, `${S}z`, `${S}X`);
const enc = (s: string): string => encodeURIComponent(s);
const reference = fc.oneof(
  fc.constantFrom(
    'npm:1.0.0',
    'npm:1.0.0-beta.1',
    'npm:v1.0.0',
    'npm:1.0.0+b',
    'npm:1.0',
    'npm:1.0.0#x',
    'npm:latest',
    `npm:1.0.0::__archiveUrl=${enc(`https://r.invalid/${S}x/-/x-1.0.0.tgz`)}`,
    `npm:1.0.0::__archiveUrl=${enc('https://cdn.invalid/x.tgz')}`,
    'npm:1.0.0::__archiveUrl=https%3A%2F%2Fh%2Fa+b',
    'npm:1.0.0::__archiveUrl=a&__archiveUrl=b',
    'npm:1.0.0::foo=bar',
    'npm:1.0.0?__archiveUrl=x',
    `https://github.com/o/r.git#commit=${SHA}`,
    `https://github.com/o/r.git#commit=${SHA}&cwd=a`,
    `https://github.com/o/r/tarball/main#commit=${SHA}`,
    `git+ssh://git@h.invalid/o/r.git#commit=${SHA}`,
    `git@h.invalid:o/r.git#commit=${SHA}`,
    `ssh://h.invalid/o/r#commit=${SHA}`,
    `o/r#commit=${SHA}`,
    `github:o/r#commit=${SHA}`,
    'https://h.invalid/x-1.0.0.tgz',
    'https://h.invalid/o/r',
    'http://h.invalid/x.tar.gz',
    'https://h.invalid/x.zip',
    'file:./a',
    'file:./a.tgz::locator=%40kitty-fixture%2Froot%40workspace%3A.',
    'file:./a#./a::hash=1&locator=%40kitty-fixture%2Froot%40workspace%3A.',
    'exec:./g.js#./g.js::hash=1',
    'link:./l::locator=%40kitty-fixture%2Froot%40workspace%3A.',
    'portal:./p::locator=%40kitty-fixture%2Froot%40workspace%3A.',
    'workspace:.',
    'workspace:packages/x',
    `patch:${S}x@npm%3A1.0.0#./p.patch::version=1.0.0&hash=1`,
    `patch:${S}x@npm%3A1.0.0#optional!builtin<compat/x>::version=1.0.0&hash=1`,
    `patch:${S}x@npm%3A1.0.0#optional!builtin<compat/x>&./p.patch::version=1.0.0&hash=1`,
    `patch:${S}x@npm%3A1.0.0#optional!builtin%3Ccompat/x%3E%26./p.patch::version=1.0.0&hash=1`,
    `patch:${S}x@npm%3A1.0.0#~builtin<compat/x>::version=1.0.0&hash=1`,
    `npm:1.0.0::__archiveUrl=${enc(`https://s.invalid/${S}x/-/x-1.0.0.tgz`)}`,
    `patch:${S}x@npm%3A1.0.0`,
    'jsr:1.0.0',
    'virtual:abc#npm:1.0.0',
    'unknown',
    'foo:bar',
    './a',
  ),
  fc.string({ maxLength: 12 }),
);
const range = fc.oneof(
  fc.constantFrom(
    'npm:^1.0.0',
    'npm:1.0.0',
    'npm:latest',
    'npm:>= 1.0.0 < 2',
    'npm:1.x || ^2.0.0-rc.1',
    `npm:${S}y@^1.0.0`,
    `npm:${S}x@^1.0.0`,
    `npm:${S}x@file:./a`,
    'npm:v1',
    'npm:not a range',
    '^1.0.0',
    'latest',
    'github:o/r',
    'o/r',
    'https://github.com/o/r.git',
    'https://h.invalid/x-1.0.0.tgz',
    'file:./a',
    './a',
    'file:./a.tgz',
    'exec:./g.js',
    'link:./l',
    'portal:./p',
    'workspace:^',
    'workspace:.',
    `patch:${S}x@npm%3A^1.0.0#./p.patch`,
    'jsr:^1.0.0',
    'virtual:abc#npm:1.0.0',
  ),
  fc.string({ maxLength: 10 }),
);
const LOC = '::locator=%40kitty-fixture%2Froot%40workspace%3A.';
// [key range, reference, version, linkType, resolution name ('' = the key's)]: shapes Yarn itself writes
const TEMPLATES: [string, string, string, string, string][] = [
  ['npm:^1.0.0', 'npm:1.0.0', '1.0.0', 'hard', ''],
  ['npm:1.0.0-beta.1', 'npm:1.0.0-beta.1', '1.0.0-beta.1', 'hard', ''],
  ['npm:latest', 'npm:2.0.0', '2.0.0', 'hard', ''],
  ['npm:>= 1.0.0 < 2', 'npm:1.0.0::__archiveUrl=ENC(https://r.invalid/NAME/-/BASE-1.0.0.tgz)', '1.0.0', 'hard', ''],
  ['npm:^1.0.0', `npm:1.0.0::__archiveUrl=${enc('https://cdn.invalid/x.tgz')}`, '1.0.0', 'hard', ''],
  [`npm:${S}y@^1.0.0`, 'npm:1.0.0', '1.0.0', 'hard', `${S}y`],
  ['github:o/r', `https://github.com/o/r.git#commit=${SHA}`, '1.0.0', 'hard', ''],
  ['https://github.com/o/r.git#main', `https://github.com/o/r.git#commit=${SHA}&cwd=a`, '1.0.0', 'hard', ''],
  ['git+ssh://git@h.invalid/o/r.git', `git+ssh://git@h.invalid/o/r.git#commit=${SHA}`, '1.0.0', 'hard', ''],
  ['https://h.invalid/x-1.0.0.tgz', 'https://h.invalid/x-1.0.0.tgz', '1.0.0', 'hard', ''],
  [`file:./a${LOC}`, `file:./a#./a::hash=1&${LOC.slice(2)}`, '1.0.0', 'hard', ''],
  [`file:./a.tgz${LOC}`, `file:./a.tgz#./a.tgz::hash=1&${LOC.slice(2)}`, '1.0.0', 'hard', ''],
  [`exec:./g.js${LOC}`, `exec:./g.js#./g.js::hash=1&${LOC.slice(2)}`, '1.0.0', 'hard', ''],
  [`link:./l${LOC}`, `link:./l${LOC}`, '0.0.0-use.local', 'soft', ''],
  [`portal:./p${LOC}`, `portal:./p${LOC}`, '0.0.0-use.local', 'soft', ''],
  ['workspace:.', 'workspace:.', '0.0.0-use.local', 'soft', ''],
  ['workspace:^', 'workspace:packages/x', '0.0.0-use.local', 'soft', ''],
  ['npm:^1.0.0', 'workspace:packages/x', '0.0.0-use.local', 'soft', ''],
  [`patch:NAME@npm%3A^1.0.0#./p.patch${LOC}`, `patch:NAME@npm%3A1.0.0#./p.patch::version=1.0.0&hash=1&${LOC.slice(2)}`, '1.0.0', 'hard', ''],
  ['patch:NAME@npm%3A^1.0.0#optional!builtin<compat/x>', 'patch:NAME@npm%3A1.0.0#optional!builtin<compat/x>::version=1.0.0&hash=1', '1.0.0', 'hard', ''],
  ['patch:NAME@npm%3A^1.0.0#optional!builtin<compat/x>', 'patch:NAME@npm%3A1.0.0#optional!builtin%3Ccompat/x%3E%26./p.patch::version=1.0.0&hash=1', '1.0.0', 'hard', ''],
  ['patch:NAME@npm%3A^1.0.0#~builtin<compat/x>', 'patch:NAME@npm%3A1.0.0#~builtin<compat/x>::version=1.0.0&hash=1', '1.0.0', 'hard', ''],
  ['npm:^1.0.0', 'npm:1.0.0::__archiveUrl=ENC(https://s.invalid/NAME/-/BASE-1.0.0.tgz)', '1.0.0', 'hard', ''],
  ['npm:^1.0.0', 'npm:1.0.0::__archiveUrl=ENC(https://registry.npmjs.org/NAME/-/BASE-1.0.0.tgz)', '1.0.0', 'hard', ''],
];
const perturb = fc.oneof(
  { weight: 4, arbitrary: fc.constant<{ f: 'none' }>({ f: 'none' }) },
  fc.record({ f: fc.constant('ref' as const), v: reference }),
  fc.record({ f: fc.constant('range' as const), v: range }),
  fc.record({ f: fc.constant('linkType' as const), v: fc.constantFrom('hard', 'soft', 'HARD') }),
  fc.record({ f: fc.constant('version' as const), v: fc.constantFrom('1.0.0', '2.0.0', '0.0.0-use.local') }),
  fc.record({ f: fc.constant('name' as const), v: name }),
);
const entry = fc.record({
  t: fc.nat({ max: TEMPLATES.length - 1 }),
  twoKeys: fc.boolean(),
  p: perturb,
  extra: fc.constantFrom('', '', '  checksum: 10c0/abc\n', '  checksum: abc\n', '  dependencies:\n    "@kitty-fixture/a": "npm:^1.0.0"\n', '  conditions: os=darwin\n', '  bin:\n    k: ./k.js\n', '  scripts:\n    a: b\n'),
});
type Gen = { t: number; twoKeys: boolean; p: { f: string; v?: string }; extra: string };
/** Entry i of a lockfile: template t, named `@kitty-fixture/e<i>`, with at most one perturbed field. */
function build(i: number, g: Gen): { keys: [string, string][]; resName: string; ref: string; version: string; linkType: string; extra: string } {
  const [r, ref, version, linkType, rn] = TEMPLATES[g.t]!;
  const n = `${S}e${i}`;
  // NAME: the entry's name; BASE: its unscoped part; ENC(u): u URI-encoded (after substitution)
  const sub = (x: string): string =>
    x
      .replaceAll('NAME', n)
      .replaceAll('BASE', `e${i}`)
      .replace(/ENC\(([^)]*)\)/g, (_m, u: string) => enc(u));
  const e = { keys: [[n, sub(r)]] as [string, string][], resName: rn === '' ? n : rn, ref: sub(ref), version, linkType, extra: g.extra };
  if (g.twoKeys && r.startsWith('npm:') && !r.includes('@')) e.keys.push([n, 'npm:^1.0.0-0']);
  if (g.p.f === 'ref') e.ref = g.p.v!;
  if (g.p.f === 'range') e.keys[0]![1] = g.p.v!;
  if (g.p.f === 'linkType') e.linkType = g.p.v!;
  if (g.p.f === 'version') e.version = g.p.v!;
  if (g.p.f === 'name') e.resName = g.p.v!;
  return e;
}
const meta = fc.constantFrom('__metadata:\n  version: 8\n  cacheKey: 10c0\n', '__metadata:\n  version: 6\n  cacheKey: 8\n', '__metadata:\n  version: 10\n', '__metadata:\n  version: 4\n');
const q = (s: string): string => JSON.stringify(s);
const render = (m: string, es: { keys: [string, string][]; resName: string; ref: string; version: string; linkType: string; extra: string }[]): string =>
  `# This file is generated by running "yarn install" inside your project.\n\n${m}\n` +
  es
    .map(
      (e) =>
        `${q(e.keys.map(([n, r]) => `${n}@${r}`).join(', '))}:\n  version: ${e.version}\n  resolution: ${q(`${e.resName}@${e.ref}`)}\n${e.extra}  languageName: node\n  linkType: ${e.linkType}\n`,
    )
    .join('\n');

// .yarnrc.yml files Yarn loads itself, and the registry scriptkitty fetches from (its own config)
const RCS: [string, Record<string, string>][] = [
  ['enableTelemetry: false\n', {}],
  ['npmRegistryServer: "https://r.invalid"\n', {}],
  ["npmRegistryServer: 'https://r.invalid/'\nnpmScopes:\n  kitty-fixture:\n    npmRegistryServer: https://s.invalid\n", {}],
  ['npmRegistryServer: "https://s.invalid"\n', { YARN_NPM_REGISTRY_SERVER: 'https://r.invalid' }],
  // NC2: a scope entry without npmRegistryServer is registry.yarnpkg.com, not the top-level server
  ['npmRegistryServer: "https://r.invalid"\nnpmScopes:\n  kitty-fixture:\n    npmAlwaysAuth: "true"\n', {}],
];
const OURS = ['https://registry.npmjs.org/', 'https://registry.yarnpkg.com/', 'https://r.invalid/', 'https://s.invalid/', 'https://cdn.invalid/'];
const DEFAULTS = ['https://registry.npmjs.org/', 'https://registry.yarnpkg.com/'];
const confs = new Map<number, Promise<Record<string, any>>>(); // eslint-disable-line @typescript-eslint/no-explicit-any
const confOf = (i: number) => {
  let c = confs.get(i);
  if (c === undefined) {
    c = berryConfigFor(RCS[i]![0], RCS[i]![1]);
    confs.set(i, c);
  }
  return c;
};
/** Independent of src: is `url` under scriptkitty's registry (registry.yarnpkg.com mirroring npm when it is the default)? */
const underOurs = (url: string, ours: string): boolean => {
  const u = new URL(url);
  const at = `${u.origin}${u.pathname}`;
  return at.startsWith(ours) || (DEFAULTS.includes(ours) && DEFAULTS.some((d) => at.startsWith(d)));
};
const noNetwork = (ours: string): RegistryClient => ({
  registryFor: () => ours,
  manifest: () => Promise.reject(new Error('no network')),
  tarball: () => Promise.reject(new Error('no network')),
});
/** The adapter, then the engine's R57 step with the head .yarnrc.yml RCS[rc] and scriptkitty's registry `ours`. */
async function classify(text: string, rc: number, ours: string): Promise<ResolvedPackage[]> {
  const pkgs = yarnBerryAdapter.parse(text, 'yarn.lock');
  const read = memReader({ '.yarnrc.yml': RCS[rc]![0] }).read;
  return resolveEffectiveRegistries(pkgs, [{ path: 'yarn.lock', adapter: yarnBerryAdapter }], read, noNetwork(ours), { env: RCS[rc]![1] });
}

/** The checks for one accepted text, against Yarn's own reading, configuration and fetchers. */
async function agree(text: string, pkgs: ResolvedPackage[], rc = 0, ours = OURS[0]!): Promise<void> {
  expect(BERRY_LEGACY_V1.test(text)).toBe(false);
  const parsed = parseStrictYaml(text, { failsafe: true, yarnSubset: true });
  expect(berryParseSyml(text)).toEqual(parsed);
  const y = await berryRead(text);
  const conf = await confOf(rc);
  const yPkgs = [...y.packages.entries()];
  const su = structUtils();
  for (let i = 0; i < yPkgs.length; i++) {
    const [loc, yp] = yPkgs[i]!;
    const p = pkgs[i]!;
    const why = `${loc} -> ${JSON.stringify(p)} (rc ${rc}, ours ${ours})`;
    expect(p.name, why).toBe(yp.name);
    const fetcher = await berryFetcher(loc);
    expect(FETCHERS[p.source], `${why} fetched by ${fetcher}`).toContain(fetcher);
    // Yarn builds only HARD packages; the adapter skips only link/workspace entries
    expect(yp.linkType === 'HARD', why).toBe(p.source !== 'link' && p.source !== 'workspace');
    // R58: the content id is the checksum Yarn verifies
    expect(p.contentId, why).toBe(y.checksums.get(loc));
    const f = berryFetchUrl(conf, loc);
    if (fetcher === 'PatchFetcher') {
      // R56a: the entry is its base only when Yarn's own patch paths are all builtin, at every layer, on itself
      const src = berryModule('@yarnpkg/plugin-patch')['patchUtils'].parseLocator(su['parseLocator'](loc, true)).sourceLocator;
      const self = su['stringifyIdent'](src) === yp.name;
      expect(p.source !== 'file', why).toBe(f.builtinOnly && self && f.fetcher !== 'none' && ['NpmSemverFetcher', 'NpmHttpFetcher'].includes(f.fetcher));
      if (p.source === 'file') {
        const base = su['stringifyLocator'](src) as string;
        // the unpatched package is analysed: as its own entry, or appended
        expect(y.packages.has(base) || pkgs.slice(yPkgs.length).some((b) => b.name === su['stringifyIdent'](src)), why).toBe(true);
      }
    }
    // I3: a registry entry is one Yarn downloads from under scriptkitty's registry
    if (p.source === 'registry') {
      expect(['NpmSemverFetcher', 'NpmHttpFetcher'], why).toContain(f.fetcher);
      expect(underOurs(f.url!, ours), `${why}: Yarn fetches ${f.url}`).toBe(true);
    }
    if (f.fetcher === 'NpmSemverFetcher' && p.source !== 'file') {
      expect(f.url, why).toMatch(new RegExp(`-${p.version.replace(/[.+]/g, '\\$&')}\\.tgz$`));
      // reclassified by R57 (Yarn's registry is another one): the URL Yarn downloads, whenever scriptkitty can tell it
      if (p.source === 'registry') expect(p.resolved, why).toBeUndefined();
      else if (!p.registryNote!.startsWith('cannot tell')) expect(p.resolved, why).toBe(f.url);
    }
    if (f.fetcher === 'NpmHttpFetcher' && p.source !== 'file') expect(p.resolved, why).toBe(f.url);
    if (fetcher === 'TarballHttpFetcher') expect(p.resolved, why).toBe(yp.reference);
    if (p.commit !== undefined) {
      const split = berryModule('@yarnpkg/plugin-git')['gitUtils'].splitRepoUrl(yp.reference);
      expect(split.treeish, why).toEqual({ protocol: 'commit', request: p.commit });
      expect(split.extra, why).toEqual({});
      const gh = berryModule('@yarnpkg/plugin-github')['githubUtils'];
      if (gh.isGithubUrl(yp.reference)) expect(gh.parseGithubUrl(yp.reference).treeish, why).toBe(p.commit);
    }
  }
  // every key descriptor Yarn stores resolves to that entry, and a resolver takes it
  for (const [desc, loc] of y.resolutions) {
    expect(y.packages.has(loc)).toBe(true);
    expect(await berryResolver(desc), desc).not.toBeNull();
  }
}

describe('yarn berry adapter vs Yarn 4.19.0 (differential)', () => {
  it('structured lockfiles: accepted ones are read and routed exactly as Yarn does', async () => {
    const sources = new Set<string>();
    let accepted = 0;
    let refused = 0;
    await fc.assert(
      fc.asyncProperty(meta, fc.array(entry, { minLength: 1, maxLength: 4 }), fc.nat({ max: RCS.length - 1 }), fc.constantFrom(...OURS), async (m, gs, rc, ours) => {
        const text = render(m, gs.map((g, i) => build(i, g)));
        let pkgs: ResolvedPackage[];
        try {
          pkgs = await classify(text, rc, ours);
        } catch (e) {
          expect(e).toBeInstanceOf(LockfileError);
          refused++;
          return;
        }
        accepted++;
        for (const p of pkgs) sources.add(`${p.source}${p.commit !== undefined ? '+commit' : ''}${p.registryNote !== undefined ? '+R57' : ''}`);
        await agree(text, pkgs, rc, ours);
      }),
      { numRuns: 1500 },
    );
    expect([...sources].sort()).toEqual(['file', 'git', 'git+commit', 'link', 'registry', 'tarball', 'tarball+R57', 'workspace']);
    expect(accepted).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
  }, 120_000);

  it('mutated text: whatever the adapter still accepts, Yarn reads identically', async () => {
    const base = render('__metadata:\n  version: 8\n  cacheKey: 10c0\n', [
      { keys: [[`${S}x`, 'npm:^1.0.0']], resName: `${S}x`, ref: 'npm:1.0.0', version: '1.0.0', linkType: 'hard', extra: '  checksum: 10c0/abc\n' },
      { keys: [[`${S}l`, 'link:./l']], resName: `${S}l`, ref: 'link:./l::locator=%40kitty-fixture%2Froot%40workspace%3A.', version: '0.0.0-use.local', linkType: 'soft', extra: '' },
      { keys: [[`${S}g`, 'github:o/r']], resName: `${S}g`, ref: `https://github.com/o/r.git#commit=${SHA}`, version: '1.0.0', linkType: 'hard', extra: '' },
    ]);
    const tok = fc.constantFrom(' ', '  ', '\n', '\r\n', '\r', '\t', '"', "'", ':', '#', '-', '?', '&a', '*a', '!', '|', '>', '{', '}', '[', ']', ',', '@', '%', '\\', '\u2028', '\u0085', '\ufeff', '---', '...', 'a', '1', 'soft', 'hard', 'npm:', 'link:', 'file:');
    let accepted = 0;
    await fc.assert(
      fc.asyncProperty(fc.nat({ max: base.length }), fc.nat({ max: 3 }), tok, async (at, del, ins) => {
        const text = base.slice(0, at) + ins + base.slice(at + del);
        let pkgs: ResolvedPackage[];
        try {
          pkgs = await classify(text, 0, OURS[0]!);
        } catch (e) {
          expect(e).toBeInstanceOf(LockfileError);
          return;
        }
        accepted++;
        await agree(text, pkgs);
      }),
      { numRuns: 2000 },
    );
    expect(accepted).toBeGreaterThan(50);
  }, 120_000);

  it('locator routing: the adapter kind is the fetcher Yarn picks (or Yarn has none / it is refused)', async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.asyncProperty(reference, async (ref) => {
        let fetcher: string | null;
        try {
          fetcher = await berryFetcher(`${S}x@${ref}`);
        } catch {
          return; // Yarn cannot even parse the locator
        }
        const k = berryLocatorKind(ref);
        seen.add(String(k));
        if (k === undefined) expect([null, 'VirtualFetcher', 'jsr:fetcher'], ref).toContain(fetcher);
        else if (k === 'npm') expect([null, ...KIND_FETCHERS['npm']!], ref).toContain(fetcher);
        else expect(KIND_FETCHERS[k], `${ref}: ${fetcher}`).toContain(fetcher);
      }),
      { numRuns: 3000 },
    );
    expect(seen.size).toBeGreaterThanOrEqual(9);
  });

  it('descriptor routing: the adapter kinds are the resolver Yarn picks (or the adapter refuses)', async () => {
    await fc.assert(
      fc.asyncProperty(range, async (r) => {
        let resolver: string | null;
        try {
          resolver = await berryResolver(`${S}x@${r}`);
        } catch {
          return;
        }
        const k = berryDescriptorKinds(`${S}x`, r);
        if (k === undefined) return;
        if (k.remap === true) expect(resolver, r).toBe('NpmRemapResolver');
        else expect(KIND_RESOLVERS[k.families[0]!], `${r}: ${resolver}`).toContain(resolver);
      }),
      { numRuns: 3000 },
    );
  });

  it('.yarnrc.yml: an approval only when Yarn itself reads enableScripts as the literal false', async () => {
    const pj = JSON.stringify({ dependenciesMeta: { [`${S}a`]: { built: true } } });
    const base = 'nodeLinker: node-modules\nenableScripts: false\nnpmScopes:\n  kitty:\n    npmRegistryServer: "https://r.invalid"\n';
    const tok = fc.constantFrom(' ', '\n', '\t', '"', "'", ':', '#', '-', '?', '&a', '*a', '!!str', '|', '>', '{', '}', '[', ']', ',', 'true', '0', '1', 'no', 'enableScripts', '---', '\r', '\ufeff');
    let approved = 0;
    await fc.assert(
      fc.property(fc.nat({ max: base.length }), fc.nat({ max: 3 }), tok, (at, del, ins) => {
        const rc = base.slice(0, at) + ins + base.slice(at + del);
        let ours: number;
        try {
          ours = parseYarnBerryApprovals(rc, pj).length;
        } catch {
          return; // a usage error approves nothing
        }
        if (ours === 0) return;
        approved++;
        const yarn = berryParseSyml(rc) as Record<string, unknown>;
        expect(['false', '0'], JSON.stringify(rc)).toContain(yarn['enableScripts']);
      }),
      { numRuns: 3000 },
    );
    expect(approved).toBeGreaterThan(100);
  });

  it('R57: the registry scriptkitty computes from .yarnrc.yml, when it can tell, is the one Yarn fetches from', async () => {
    const bases = [
      'npmRegistryServer: "https://r.invalid/a"\nnpmScopes:\n  kitty-fixture:\n    npmRegistryServer: "https://s.invalid"\n  other:\n    npmAlwaysAuth: "true"\n',
      "npmRegistryServer: 'https://r.invalid'\nnpmScopes:\n  other:\n    npmRegistryServer: https://s.invalid/b/\n",
      // NC2: scope entries without a server, and the built-in jsr scope
      'npmRegistryServer: "https://r.invalid/a"\nnpmScopes:\n  kitty-fixture:\n    npmAlwaysAuth: "true"\n  jsr:\n    npmAlwaysAuth: "true"\n',
      'npmRegistryServer: "https://r.invalid/a"\nnpmScopes:\n  jsr:\n    npmRegistryServer: "https://j.invalid"\n',
    ];
    const names = [`${S}x`, '@jsr/kitty-fixture__x'];
    const tok = fc.constantFrom(' ', '  ', '\n', '\t', '"', "'", "''", ':', '#', '-', '?', '&a', '*a', '!!str', '|', '>', '{', '}', '[', ']', ',', 'jsr', 'npmAlwaysAuth: "true"', '${R}', '${R:-https://e.invalid}', 'onConflict: reset', 'value', 'kitty-fixture', 'npmRegistryServer', 'npmScopes', 'https://e.invalid', '/', '---', '\r', '\ufeff', '\u2028');
    const envs: Record<string, string>[] = [{}, { YARN_NPM_REGISTRY_SERVER: 'https://env.invalid/x' }, { yarn_npm_registry_server: 'https://env.invalid' }, { R: 'https://e2.invalid' }];
    let told = 0;
    await fc.assert(
      fc.asyncProperty(fc.nat({ max: bases.length - 1 }), fc.nat({ max: 140 }), fc.nat({ max: 3 }), tok, fc.nat({ max: envs.length - 1 }), fc.nat({ max: 1 }), async (b, at, del, ins, e, ni) => {
        const base = bases[b]!;
        const rc = base.slice(0, Math.min(at, base.length)) + ins + base.slice(Math.min(at, base.length) + del);
        const name = names[ni]!;
        const ours = (await pmRegistryFor('yarn-berry', memReader({ '.yarnrc.yml': rc }).read, { env: envs[e]! }))(name);
        if (ours === undefined) return;
        let conf: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
        try {
          conf = await berryConfigFor(rc, envs[e]);
        } catch {
          return; // Yarn refuses to start: nothing is installed
        }
        told++;
        const scope = name.slice(1, name.indexOf('/'));
        const yarn = berryModule('@yarnpkg/plugin-npm')['npmConfigUtils'].getScopeRegistry(scope, { configuration: conf }) as string;
        expect(ours, JSON.stringify({ rc, env: envs[e], name })).toBe(`${yarn}/`); // Yarn drops one trailing '/' and joins with '/<path>'
      }),
      { numRuns: 800 },
    );
    expect(told).toBeGreaterThan(100);
  }, 120_000);

  it('R56a: the patch-path visitor scriptkitty mirrors is still the one in the bundle', () => {
    expect(berryPatchVisitorUnchanged()).toBe(true);
  });

  it('berryIsGitUrl (linear) is gitUtils.isGitUrl', async () => {
    const isGitUrl = berryModule('@yarnpkg/plugin-git')['gitUtils'].isGitUrl as (s: string) => boolean;
    const parts = fc.constantFrom('https:', 'http:', 'git+https:', 'git+', 'git@', 'ssh:', 'github:', 'https://github.com/', '//', '/', 'a', 'o', 'r', '.git', '.', '..', '#', '\n', '\r', '\u2028', ' ', ':', '@', 'tarball', '-', '_', 'x.git#y');
    await fc.assert(
      fc.property(fc.array(parts, { maxLength: 9 }).map((t) => t.join('')), (u) => {
        expect(berryIsGitUrl(u), JSON.stringify(u)).toBe(isGitUrl(u));
      }),
      { numRuns: 20000 },
    );
  });

  it('npm ranges the adapter takes for sure are ranges Yarn takes (semver.validRange subset)', async () => {
    const tokens = fc.array(fc.constantFrom('1', '0', '01', '.', 'x', 'X', '*', '^', '~', '~>', '>', '<', '=', '-', ' ', ' - ', ' || ', '||', 'v', '-rc', '+b', '999999999999999', '1234567890123456', 'a'), { maxLength: 8 }).map((t) => t.join(''));
    await fc.assert(
      fc.asyncProperty(tokens, async (r) => {
        const k = berryDescriptorKinds(`${S}x`, `npm:${r}`);
        if (k === undefined) return;
        expect(['NpmSemverResolver', 'NpmTagResolver'], JSON.stringify(r)).toContain(await berryResolver(`${S}x@npm:${r}`));
      }),
      { numRuns: 4000 },
    );
  });
});
