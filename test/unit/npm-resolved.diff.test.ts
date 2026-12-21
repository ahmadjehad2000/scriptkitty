import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { npmAdapter } from '../../src/lockfiles/npm.js';
import { hostedGitOf, NPM_THROWS, npmHostedGit, npmParseUrl } from '../../src/lockfiles/npm-hosted-git.js';
import { pnpmAdapter } from '../../src/lockfiles/pnpm.js';
import { yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';
import { yarnLockedRemoteType } from '../helpers/yarn-oracle.js';

// R107 differential: scriptkitty's reading of a lockfile URL against the package managers' own code, used only here
// as an oracle and never at runtime: npm 10.9.9's bundled npm-package-arg and hosted-git-info (from the Node 22
// install, as on the CI images), Yarn 1.22.22 (devDependency) and pnpm 10's isGitHostedPkgUrl (from its bundle).
const NPM_MODULES = '/opt/node22/lib/node_modules/npm/node_modules/';
const PNPM_BUNDLE = '/opt/node22/lib/node_modules/pnpm/dist/pnpm.cjs';
const haveNpm = existsSync(`${NPM_MODULES}npm-package-arg/package.json`) && existsSync(`${NPM_MODULES}hosted-git-info/package.json`);
const havePnpm = existsSync(PNPM_BUNDLE);

interface Hosted {
  type: string;
  committish: string | null;
}
interface Npa {
  type: string;
  hosted?: Hosted;
}
type NpaFn = (arg: string) => Npa;
interface Hgi {
  fromUrl(u: string, o?: object): Hosted | undefined;
  parseUrl(u: string): URL | undefined;
}

const oracle = (): { npa: NpaFn; hgi: Hgi; versions: string } => {
  const req = createRequire(import.meta.url);
  const npa = req(`${NPM_MODULES}npm-package-arg`) as NpaFn;
  const hgi = req(`${NPM_MODULES}hosted-git-info`) as Hgi;
  const v = (m: string): string => (JSON.parse(readFileSync(`${NPM_MODULES}${m}/package.json`, 'utf8')) as { version: string }).version;
  return { npa, hgi, versions: `npm-package-arg ${v('npm-package-arg')}, hosted-git-info ${v('hosted-git-info')}` };
};

const SHA = '0123456789abcdef0123456789abcdef01234567';
const HOSTS = [
  'bitbucket.org',
  'github.com',
  'gitlab.com',
  'gist.github.com',
  'git.sr.ht',
  'www.github.com',
  'www.bitbucket.org',
  'BitBucket.ORG',
  'GITHUB.COM',
  'bitbucket.org.',
  'github.com.',
  'xn--bitbucet-1za.org',
  'bitbücket.org',
  'ｇｉｔｈｕｂ.com',
  'codeberg.org',
  'registry.npmjs.org',
  'npm.corp.invalid',
  '127.0.0.1',
];
const PATHS = [
  '/attacker/purr/-/purr-0.4.1.tgz',
  '/attacker/purr/-/../downloads/purr-0.4.1.tgz',
  '/attacker/purr/tree/main/-/purr-0.4.1.tgz',
  `/attacker/purr/tree/${SHA}/-/purr-0.4.1.tgz`,
  `/attacker/purr/tree/${SHA.toUpperCase()}/-/purr-0.4.1.tgz`,
  '/attacker/purr/tree',
  '/attacker/purr/blob/main/-/purr-0.4.1.tgz',
  '/attacker/purr/get/-/purr-0.4.1.tgz',
  '/attacker/purr/archive/-/purr-0.4.1.tgz',
  '/attacker/purr/raw/-/purr-0.4.1.tgz',
  '/attacker/purr.git/-/purr-0.4.1.tgz',
  '/~attacker/purr/-/purr-0.4.1.tgz',
  '/attacker/0123abcd/-/purr-0.4.1.tgz',
  '/attacker/-/purr-0.4.1.tgz',
  '/purr/-/purr-0.4.1.tgz',
  '/@kitty-fixture/purr/-/purr-0.4.1.tgz',
  '/api/v4/packages/npm/@kitty-fixture/purr/-/@kitty-fixture/purr-0.4.1.tgz',
  '/attacker/purr/-/purr-0.4.1.tgz?x=1',
  `/attacker/purr/-/purr-0.4.1.tgz#${SHA}`,
  '/attacker/purr/-/purr-0.4.1.tgz#main',
  '/attacker/%E0%A4%A/-/purr-0.4.1.tgz',
  '/attacker/purr/-/purr-0.4.1.tgz#%E0%A4%A',
  '/attacker',
  '/',
];
const SCHEMES = ['https://', 'http://', 'HTTPS://', 'git+https://', 'GIT+HTTPS://'];
const USERINFO = ['', 'user@', 'user:fake-token-1@'];
const PORTS = ['', ':443', ':8443'];

function corpus(): string[] {
  const out = new Set<string>();
  for (const h of HOSTS) for (const p of PATHS) for (const s of SCHEMES) for (const u of USERINFO) for (const port of PORTS) out.add(`${s}${u}${h}${port}${p}`);
  for (const extra of [
    'https:bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
    'https:/bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
    'https://bitbucket.org:abc/attacker/purr/-/purr-0.4.1.tgz',
    'https://registry.npmjs.org:abc/purr/-/purr-0.4.1.tgz',
    'https://bitbucket.org\\attacker\\purr\\-\\purr-0.4.1.tgz',
    'https://constructor/attacker/purr/-/purr-0.4.1.tgz',
    'https://@bitbucket.org/attacker/purr/-/purr-0.4.1.tgz',
    'https://bitbucket.org/attacker/purr/-/purr-0.4.1.tgz#',
    'https://[::1]/attacker/purr/-/purr-0.4.1.tgz',
    'git+ssh://git@bitbucket.org/attacker/purr.git',
    'git://github.com/attacker/purr.git',
    `github:attacker/purr#${SHA}`,
    'GITHUB:attacker/purr',
    'gist:0123abcd',
    'sourcehut:~attacker/purr',
    'bitbucket:attacker/purr',
    'git@github.com:attacker/purr.git',
  ]) out.add(extra);
  return [...out];
}

/** The npm adapter's source (and commit) for one `resolved`, through a real parse. */
function oursAll(urls: string[]): { source: string; commit?: string }[] {
  const packages: Record<string, unknown> = {};
  urls.forEach((u, i) => {
    packages[`node_modules/k${i}`] = { name: '@kitty-fixture/purr', version: '0.4.1', resolved: u, integrity: 'sha512-AAAA' };
  });
  const got = npmAdapter.parse(JSON.stringify({ lockfileVersion: 3, packages }), 'package-lock.json');
  expect(got.length).toBe(urls.length);
  return got.map((p) => ({ source: p.source, ...(p.commit !== undefined ? { commit: p.commit } : {}) }));
}

describe.skipIf(!haveNpm)('R107 differential: npm lockfile URLs against npm 10.9.9 (npm-package-arg, hosted-git-info)', () => {
  const urls = corpus();

  it(`hosted-git-info: same host and committish, same parseUrl, on ${urls.length} URLs`, () => {
    const { hgi } = oracle();
    const diffs: string[] = [];
    for (const u of urls) {
      let w: string;
      try {
        const want = hgi.fromUrl(u, { noGitPlus: true, noCommittish: true });
        w = want === undefined ? 'none' : `${want.type}#${want.committish ?? ''}`;
      } catch {
        w = NPM_THROWS;
      }
      const got = hostedGitOf(u);
      const g = got === undefined ? 'none' : got === NPM_THROWS ? NPM_THROWS : `${got.host}#${got.committish}`;
      if (w !== g) diffs.push(`${u}: hosted-git-info ${w}, ours ${g}`);
      const pw = hgi.parseUrl(u)?.href ?? 'none';
      const pg = npmParseUrl(u)?.href ?? 'none';
      if (pw !== pg) diffs.push(`${u}: parseUrl ${pw}, ours ${pg}`);
    }
    expect(diffs).toEqual([]);
  });

  it('npm-package-arg: git exactly where npm says git (with its commit); registry only where npm says remote', () => {
    const { npa, versions } = oracle();
    const ours = oursAll(urls);
    const diffs: string[] = [];
    const tally: Record<string, number> = {};
    urls.forEach((u, i) => {
      let theirs: string;
      let committish: string | null | undefined;
      try {
        const r = npa(u);
        theirs = r.type;
        committish = r.hosted?.committish;
      } catch {
        theirs = 'throws';
      }
      const o = ours[i]!;
      const k = `${theirs} -> ${o.source}`;
      tally[k] = (tally[k] ?? 0) + 1;
      if ((theirs === 'git') !== (o.source === 'git')) diffs.push(`${u}: npm ${theirs}, ours ${o.source}`);
      if (o.source === 'registry' && theirs !== 'remote') diffs.push(`${u}: npm ${theirs}, ours registry`);
      const npmCommit = committish !== null && committish !== undefined && /^[0-9a-f]{40}$/i.test(committish) ? committish.toLowerCase() : undefined;
      if (o.source === 'git' && committish !== undefined && o.commit !== npmCommit) diffs.push(`${u}: npm commit ${String(npmCommit)}, ours ${String(o.commit)}`);
    });
    expect(diffs, versions).toEqual([]);
    // every class is represented
    expect(Object.keys(tally).sort()).toEqual(expect.arrayContaining(['git -> git', 'remote -> registry', 'remote -> tarball', 'throws -> tarball']));
  });

  it('npm rewrites a lockfile URL to its registry (#registryResolved), then reads it again: ours agrees on git', () => {
    const { npa, hgi } = oracle();
    const remote = urls.filter((u) => {
      try {
        return npa(u).type === 'remote';
      } catch {
        return false;
      }
    });
    const registries = [
      'https://registry.npmjs.org/',
      'https://npm.corp.invalid/npm/',
      'https://bitbucket.org/attacker/',
      'https://github.com/attacker/',
      'https://gitlab.com/api/v4/packages/npm/',
      'https://git.sr.ht/~attacker/',
      'https://gist.github.com/',
    ];
    const diffs: string[] = [];
    for (const reg of registries) {
      for (const u of remote) {
        const w = hgi.parseUrl(u)!;
        const g = npmParseUrl(u)!;
        const rewritten = `${reg.slice(0, -1)}${w.pathname}${w.searchParams.toString()}`;
        if (rewritten !== `${reg.slice(0, -1)}${g.pathname}${g.searchParams.toString()}`) diffs.push(`${u}: rewrite differs`);
        let theirs: string;
        try {
          theirs = npa(`purr@${rewritten}`).type;
        } catch {
          theirs = 'throws';
        }
        const ours = npmHostedGit(rewritten);
        if ((theirs === 'git') !== (ours !== undefined && ours !== NPM_THROWS) || (theirs === 'throws') !== (ours === NPM_THROWS)) diffs.push(`${reg} ${u}: npm ${theirs}`);
      }
    }
    expect(diffs).toEqual([]);
  });
});

it.skipIf(haveNpm)('R107 differential: npm 10.9.9 modules not found under /opt/node22 (skipped)', () => {
  console.warn(`skipped: ${NPM_MODULES} has no npm-package-arg / hosted-git-info; the npm differential needs the Node 22 npm install`);
});

describe('R107 audit: Yarn 1.22.22 fetches a locked registry entry as a tarball unless `resolved` is a git URL', () => {
  it('a registry entry of the Yarn 1 adapter is fetched by TarballFetcher (which checks the integrity)', () => {
    const urls = corpus().filter((u) => !/\s/.test(u) && !u.includes('"'));
    const diffs: string[] = [];
    const tally: Record<string, number> = {};
    for (const u of urls) {
      const lock = `# yarn lockfile v1\n\n"@kitty-fixture/purr@0.4.1":\n  version "0.4.1"\n  resolved "${u}"\n  integrity sha512-AAAA\n`;
      let ours: string;
      try {
        ours = yarnClassicAdapter.parse(lock, 'yarn.lock')[0]!.source;
      } catch {
        ours = 'refused';
      }
      const theirs = yarnLockedRemoteType(u);
      tally[`${theirs} -> ${ours}`] = (tally[`${theirs} -> ${ours}`] ?? 0) + 1;
      if (ours === 'registry' && theirs !== 'tarball') diffs.push(`${u}: yarn ${theirs}, ours registry`);
      if (theirs === 'git' && ours !== 'git' && ours !== 'refused') diffs.push(`${u}: yarn git, ours ${ours}`);
    }
    expect(diffs).toEqual([]);
    // the git URLs of the corpus (git+https) are refused: a registry range locked to a git URL is no Yarn 1 lockfile
    expect(tally).toMatchObject({ 'tarball -> registry': expect.any(Number), 'git -> refused': expect.any(Number) });
  });
});

describe.skipIf(!havePnpm)('R107 audit: pnpm 10 isGitHostedPkgUrl (from its bundle)', () => {
  it('a registry entry of the pnpm adapter is one pnpm fetches as a plain remote tarball', () => {
    const src = readFileSync(PNPM_BUNDLE, 'utf8');
    const m = /function isGitHostedPkgUrl\(url\) \{\n\s*return ([^\n]+);\n\s*\}/.exec(src);
    expect(m, 'isGitHostedPkgUrl not found in the pnpm bundle').not.toBeNull();
    // pickFetcher still dispatches on it, after pkgSnapshotToResolution's new URL(tarball, registry)
    expect(src).toContain('} else if (isGitHostedPkgUrl(resolution.tarball)) {');
    expect(src).toContain('tarball = new url_1.default.URL(pkgSnapshot.resolution.tarball, registry.endsWith("/") ? registry : `${registry}/`).toString();');
    const isGitHosted = new Function('url', `return ${m![1]!};`) as (url: string) => boolean;
    const fetchedAsGit = (u: string): boolean => {
      if (isGitHosted(u)) return true;
      try {
        return isGitHosted(new URL(u, 'https://registry.npmjs.org/').toString());
      } catch {
        return false;
      }
    };
    const diffs: string[] = [];
    let registry = 0;
    for (const u of [...corpus(), 'https://gitlab.com/a/@kitty-fixture/purr/-/purr-0.4.1.tgz?tar.gz', 'HTTPS://BITBUCKET.ORG/tar.gz/@kitty-fixture/purr/-/purr-0.4.1.tgz']) {
      if (/[\s'\\]/.test(u)) continue;
      const lock = `lockfileVersion: '9.0'\npackages:\n  '@kitty-fixture/purr@0.4.1':\n    resolution: {integrity: sha512-x, tarball: '${u}'}\n`;
      let ours: string;
      try {
        ours = pnpmAdapter.parse(lock, 'pnpm-lock.yaml')[0]!.source;
      } catch {
        ours = 'refused';
      }
      if (ours === 'registry') registry++;
      if (ours === 'registry' && fetchedAsGit(u)) diffs.push(u);
    }
    expect(diffs).toEqual([]);
    expect(registry).toBeGreaterThan(0);
  });
});
