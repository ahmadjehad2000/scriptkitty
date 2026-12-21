import { execFile } from 'node:child_process';
import { accessSync, constants, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCheck } from '../../src/core/engine.js';
import { SEVERITY, type ResolvedPackage } from '../../src/core/model.js';
import { bunAdapter } from '../../src/lockfiles/bun.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { createRegistryClient, type RegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfig } from '../../src/registry/config.js';
import { pmRegistryFor } from '../../src/registry/effective.js';
import { verifySri } from '../../src/registry/integrity.js';
import { fsExists, fsReader } from '../../src/util/fsread.js';
import { parseJsonc } from '../../src/util/jsonc.js';
import { startFakeRegistry, type FakePkg, type FakeRegistry } from '../fake-registry/server.js';
import { isolatedEnv } from '../helpers/bun-env.js';
import { memReader } from '../helpers/npm-project.js';
import { writeTarGz } from '../helpers/tar-write.js';

// R61/R62 differential oracle: real Bun (the `bun` on PATH, written against 1.4.4) installs generated bun.lock
// variants with `bun install --frozen-lockfile` from a fake registry and a fake GitHub API, running every install
// script it decides to run (each fixture script only drops a marker file). Whenever the adapter accepts a variant,
// Bun must read it the same way:
// - download oracle: if every tarball the adapter predicts is served with bytes matching the integrity it read,
//   Bun succeeds, re-resolves nothing (no manifest request) and downloads exactly the predicted URLs; a git entry
//   with a 40-hex commit installs that commit; otherwise Bun fails (an integrity it checks, or a tarball that is
//   not there); and Bun never succeeds after re-resolving (that would install something no lockfile entry names);
// - script oracle (I1): every package whose install script Bun ran has a finding in `runCheck` on the same tree
//   (or scriptkitty refuses the tree), whatever Bun fetched it from.
// Variants: Bun's own lockfile, re-serialized with random comments, whitespace, trailing commas, \u escapes,
// BOM and line endings, plus mutations of what Bun fetches (registry slots, integrities, versions, git commits,
// metadata flags, tuple shapes, keys): every mutation at every key once (deterministic), then random
// combinations. Scenario variants cover repository .env files (R68), redirected caches (R67), patches and
// trustedDependencies; the bundled-entry rule is checked against each parent kind (C1). Variants the adapter
// refuses are counted, not checked (stricter is fine).

const S = '@kitty-fixture/';
// SCRIPTKITTY_BUN_DIFF_RUNS=<n> for a longer run; SCRIPTKITTY_BUN_DIFF_STATS=1 prints counts and runtime.
const RUNS = Number(process.env['SCRIPTKITTY_BUN_DIFF_RUNS'] ?? '120');

function findBun(): string | undefined {
  for (const d of (process.env['PATH'] ?? '').split(delimiter)) {
    for (const exe of ['bun', 'bun.exe']) {
      const p = join(d, exe);
      try {
        accessSync(p, constants.X_OK);
        return p;
      } catch {
        // not here
      }
    }
  }
  return undefined;
}
const BUN = findBun();
if (BUN === undefined) {
  process.stderr.write('bun.diff.fuzz: NOT RUN: `bun` is not on PATH, so the real-Bun differential cannot run (install Bun 1.4.x)\n');
}

const run = promisify(execFile);

/** An install script that only drops a marker file named after the package into $KITTY_MARKS. */
const markerName = (name: string): string => name.replace('/', '+');
/** The marker names the package and the version Bun ran it as (Bun sets npm_package_version for scripts). */
const mark = (name: string): string => `touch "$KITTY_MARKS/${markerName(name)}@$npm_package_version"`;
const marked = (name: string, version: string, rest: Partial<FakePkg> = {}, hook = 'postinstall'): FakePkg => ({
  name,
  version,
  files: { 'index.js': `${name}@${version}` },
  ...rest,
  scripts: { [hook]: mark(name) },
});

const N_JSON = (scripts: boolean): string =>
  `{\n  "name": "${S}n",\n  "version": "1.0.0",\n${scripts ? `  "scripts": { "postinstall": "${mark(`${S}n`).replaceAll('"', '\\"')}" },\n` : ''}  "dependencies": { "${S}dep": "^1.0.0" }\n}\n`;

const PKGS: FakePkg[] = [
  marked(`${S}a`, '1.0.0'),
  { name: `${S}a`, version: '1.1.0', files: { 'index.js': 'x' } },
  { name: `${S}b`, version: '2.0.0', files: { 'index.js': 'b' } },
  marked(`${S}c`, '3.0.0', {}, 'preinstall'),
  { name: `${S}dep`, version: '1.0.0', files: { 'i.js': '1' } },
  { name: `${S}dep`, version: '2.0.0', files: { 'i.js': '2' } },
  { name: `${S}m`, version: '1.0.0', files: { 'm.js': 'm' }, fields: { dependencies: { [`${S}dep`]: '^1.0.0' }, bundleDependencies: [`${S}dep`] } },
  { name: `${S}n`, version: '1.0.0', files: { 'n.js': 'n' }, fields: { dependencies: { [`${S}dep`]: '^1.0.0' } }, packageJsonRaw: N_JSON(false) },
  // C1: e@1.0.0 (scripted) is only ever a nested dependency, under the parent kind a test puts it
  marked(`${S}e`, '1.0.0'),
  { name: `${S}e`, version: '2.0.0', files: { 'e.js': 'e' } },
  { name: `${S}pe`, version: '1.0.0', files: { 'p.js': 'p' }, fields: { dependencies: { [`${S}e`]: '1.0.0' } } },
];
/** The other registry serves the same names and versions, each with an install script (what an attacker serves). */
const EVIL: FakePkg[] = PKGS.map((p) => marked(p.name, p.version, p.fields === undefined ? {} : { fields: p.fields }));

const TRUSTED = ['a', 'alias', 'b', 'c', 'dep', 'm', 'n', 'e', 'pe', 'httpe', 'dir', 'linked', 'http', 'tgz', 'g', 'gh', 'ge', 'ghe', 'ws', 'pw'].map((n) => `${S}${n}`);

interface Env {
  dir: string;
  reg: FakeRegistry;
  /** The same packages, each with an install script, served at the flat `/-/<file>` layout on another port. */
  other: FakeRegistry;
  gh: { url: string; requests: string[]; close(): Promise<void> };
  /** commit → package.json version of the local git dependency. */
  commits: Map<string, string>;
  /** The second git repository (a parent of e@1.0.0), as a git+file URL. */
  repoE: string;
  lock: Record<string, unknown>;
  /** scriptkitty's registry client: the fake registry Bun's bunfig names. */
  client: RegistryClient;
}

const PROJECT = 'project';

async function setup(): Promise<Env> {
  const reg = await startFakeRegistry(PKGS, { registryLayout: true });
  const other = await startFakeRegistry(EVIL);
  const ghTgz = writeTarGz({ 'package.json': JSON.stringify({ name: `${S}gh`, version: '7.0.0', scripts: { postinstall: mark(`${S}gh`) } }) }, { prefix: 'kitty-gh-abc1234/' });
  const gheTgz = writeTarGz({ 'package.json': JSON.stringify({ name: `${S}ghe`, version: '7.0.0', dependencies: { [`${S}e`]: '1.0.0' } }) }, { prefix: 'kitty-ghe-abc1234/' });
  const ghRequests: string[] = [];
  const ghServer = createServer((req, res) => {
    ghRequests.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'application/x-gzip' });
    res.end((req.url ?? '').includes('/ghe/') ? gheTgz : ghTgz);
  });
  await new Promise<void>((resolve) => ghServer.listen(0, '127.0.0.1', resolve));
  const gh = {
    url: `http://127.0.0.1:${(ghServer.address() as AddressInfo).port}`,
    requests: ghRequests,
    close: () => new Promise<void>((resolve) => ghServer.close(() => resolve())),
  };
  const dir = mkdtempSync(join(tmpdir(), 'kitty-bundiff-'));
  const put = (rel: string, text: string | Uint8Array): void => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  const gitEnv = { ...isolatedEnv(), GIT_AUTHOR_NAME: 'k', GIT_AUTHOR_EMAIL: 'k@example.invalid', GIT_COMMITTER_NAME: 'k', GIT_COMMITTER_EMAIL: 'k@example.invalid' };
  const commits = new Map<string, string>();
  const repo = join(dir, 'repo');
  for (const version of ['5.0.0', '5.0.1']) {
    put('repo/package.json', JSON.stringify({ name: `${S}g`, version, scripts: { postinstall: mark(`${S}g`) } }));
    if (version === '5.0.0') await run('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
    await run('git', ['-C', repo, 'add', '.'], { env: gitEnv });
    await run('git', ['-C', repo, 'commit', '-q', '-m', version], { env: gitEnv });
    commits.set((await run('git', ['-C', repo, 'rev-parse', 'HEAD'], { env: gitEnv })).stdout.trim(), version);
  }
  const repoE = join(dir, 'repo-e');
  put('repo-e/package.json', JSON.stringify({ name: `${S}ge`, version: '1.0.0', dependencies: { [`${S}e`]: '1.0.0' } }));
  await run('git', ['init', '-q', '-b', 'main', repoE], { env: gitEnv });
  await run('git', ['-C', repoE, 'add', '.'], { env: gitEnv });
  await run('git', ['-C', repoE, 'commit', '-q', '-m', 'e'], { env: gitEnv });
  put(
    `${PROJECT}/package.json`,
    JSON.stringify({
      name: `${S}root`,
      workspaces: ['packages/*'],
      dependencies: {
        [`${S}a`]: '^1.0.0',
        [`${S}alias`]: `npm:${S}b@^2.0.0`,
        [`${S}c`]: '^3.0.0',
        [`${S}m`]: '1.0.0',
        [`${S}n`]: '1.0.0',
        [`${S}dir`]: 'file:./local/dir',
        [`${S}linked`]: 'link:./local/linked',
        [`${S}ws`]: 'workspace:*',
        [`${S}http`]: `${reg.url}${S}b/-/b-2.0.0.tgz`,
        [`${S}tgz`]: 'file:./local/t.tgz',
        [`${S}g`]: `git+file://${repo}`,
        [`${S}gh`]: 'github:kitty/gh#v1',
      },
      trustedDependencies: TRUSTED,
    }),
  );
  put(`${PROJECT}/packages/ws/package.json`, JSON.stringify({ name: `${S}ws`, version: '1.0.0', dependencies: { [`${S}a`]: '1.0.0' } }));
  put(`${PROJECT}/local/dir/package.json`, JSON.stringify({ name: `${S}dir`, version: '1.2.3', scripts: { postinstall: mark(`${S}dir`) } }));
  put(`${PROJECT}/local/linked/package.json`, JSON.stringify({ name: `${S}linked`, version: '4.0.0' }));
  put(`${PROJECT}/local/t.tgz`, writeTarGz({ 'package.json': JSON.stringify({ name: `${S}tgz`, version: '1.0.0', scripts: { postinstall: mark(`${S}tgz`) } }) }));
  put(`${PROJECT}/bunfig.toml`, `[install]\nregistry = "${reg.url}"\n`);
  const client = createRegistryClient(loadRegistryConfig({ files: { npmrc: [`registry=${reg.url}`] }, env: {} }), { retries: 0 });
  const env: Env = { dir, reg, other, gh, commits, repoE: `git+file://${repoE}`, lock: {}, client };
  const res = await bun(env, ['install', '--lockfile-only']);
  if (res.code !== 0) throw new Error(`bun install --lockfile-only failed: ${res.out}`);
  env.lock = parseJsonc(readFileSync(join(dir, PROJECT, 'bun.lock'), 'utf8')) as Record<string, unknown>;
  return env;
}

interface BunOpts {
  /** Project directory under env.dir (default PROJECT). */
  project?: string;
  env?: Record<string, string>;
  /** Leave BUN_INSTALL_CACHE_DIR unset, so the project's own config picks the cache (R67 scenarios). */
  ownCache?: boolean;
  /** Marker directory: when set, install scripts run and drop their markers there. */
  marks?: string;
}

async function bun(env: Env, args: string[], o: BunOpts = {}): Promise<{ code: number; out: string }> {
  const cache = mkdtempSync(join(env.dir, 'cache-'));
  const home = mkdtempSync(join(env.dir, 'home-'));
  try {
    const r = await run(BUN!, args, {
      cwd: join(env.dir, o.project ?? PROJECT),
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...isolatedEnv(),
        HOME: home,
        USERPROFILE: home, // the home Bun reads on Windows
        HTTP_PROXY: '',
        HTTPS_PROXY: '',
        http_proxy: '',
        https_proxy: '',
        NO_PROXY: '127.0.0.1',
        GITHUB_API_URL: env.gh.url,
        ...(o.ownCache === true ? {} : { BUN_INSTALL_CACHE_DIR: cache }),
        KITTY_MARKS: o.marks ?? join(env.dir, 'no-marks'),
        DO_NOT_TRACK: '1',
        CI: '1',
        ...o.env,
      },
    });
    return { code: 0, out: r.stdout + r.stderr };
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof x.code === 'number' ? x.code : 1, out: `${x.stdout ?? ''}${x.stderr ?? ''}` };
  } finally {
    rmSync(cache, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

/** A frozen install with scripts: the markers of every package whose script Bun ran. */
interface Ran {
  name: string;
  version: string;
}

async function install(env: Env, o: BunOpts = {}): Promise<{ code: number; out: string; ran: string[]; marks: Ran[] }> {
  const marks = join(env.dir, 'marks');
  rmSync(marks, { recursive: true, force: true });
  mkdirSync(marks);
  rmSync(join(env.dir, o.project ?? PROJECT, 'node_modules'), { recursive: true, force: true });
  const res = await bun(env, ['install', '--frozen-lockfile'], { ...o, marks });
  const found = readdirSync(marks)
    .map((m): Ran => {
      const at = m.lastIndexOf('@');
      return { name: m.slice(0, at).replace('+', '/'), version: m.slice(at + 1) };
    })
    .sort((x, y) => `${x.name}@${x.version}`.localeCompare(`${y.name}@${y.version}`));
  return { ...res, ran: [...new Set(found.map((r) => r.name))], marks: found };
}

/**
 * Script oracle (I1, m1 of round 2): each package version whose script Bun ran has a finding that asks for
 * action in runCheck on the same tree, or scriptkitty refuses the tree. runCheck gets a base without approvals,
 * so the fixture's trustedDependencies (which Bun needs to run anything) cannot turn a finding into the
 * informational PM_APPROVED_UNPINNED (R36). A NEW_SCRIPTED, CHANGED_APPROVED or PENDING finding must name the
 * version Bun ran; UNVERIFIABLE and INCOMPLETE name what scriptkitty could not check, so the name is enough.
 */
async function scriptOracle(env: Env, ran: Ran[], label: string, project = PROJECT): Promise<void> {
  const root = join(env.dir, project);
  const base = memReader({ 'package.json': JSON.stringify({ name: `${S}root` }) });
  let report: Awaited<ReturnType<typeof runCheck>>;
  try {
    report = await runCheck({ head: fsReader(root), headExists: fsExists(root), base: base.read, baseExists: base.exists, client: env.client });
  } catch (e) {
    if (e instanceof LockfileError) return;
    throw e;
  }
  const covers = (r: Ran) => (f: (typeof report.findings)[number]): boolean =>
    f.name === r.name && SEVERITY[f.kind] !== 'info' && (f.kind === 'UNVERIFIABLE' || f.kind === 'INCOMPLETE' || f.version === r.version);
  for (const r of ran) {
    if (r.name === `${S}ws` || r.name === `${S}pw` || r.name === `${S}root`) continue; // the repository's own code
    expect(report.findings.some(covers(r)), `Bun ran the install script of ${r.name}@${r.version}, scriptkitty reports nothing that asks for action: ${label}\n${JSON.stringify(report.findings.map((f) => [f.kind, f.name, f.version]))}`).toBe(true);
  }
}

// ---- serializer with random formatting --------------------------------------------------------------------

interface Fmt {
  sep: string[];
  trailing: boolean[];
  escape: boolean[];
}
const SEPS = ['', ' ', '\n', '\r\n', '\t', '/* c */', '// c\n', '// c\r', '/* "x": [ */', '\n  '];

function serialize(v: unknown, f: Fmt): string {
  let k = 0;
  const pick = <T>(a: T[], d: T): T => (a.length === 0 ? d : a[k++ % a.length]!);
  const sep = (): string => pick(f.sep, '');
  const lit = (s: string): string => {
    let out = '"';
    for (const ch of s) {
      const c = ch.charCodeAt(0);
      if (ch === '"' || ch === '\\' || c < 0x20 || (pick(f.escape, false) && ch.length === 1)) out += `\\u${c.toString(16).padStart(4, '0')}`;
      else out += ch;
    }
    return `${out}"`;
  };
  const go = (x: unknown): string => {
    if (typeof x === 'string') return lit(x);
    if (x === null || typeof x !== 'object') return JSON.stringify(x);
    const items = Array.isArray(x) ? x.map((y) => `${sep()}${go(y)}${sep()}`) : Object.entries(x).map(([key, y]) => `${sep()}${lit(key)}${sep()}:${sep()}${go(y)}${sep()}`);
    const tail = items.length > 0 && pick(f.trailing, true) ? ',' : '';
    return Array.isArray(x) ? `[${items.join(',')}${tail}${sep()}]` : `{${items.join(',')}${tail}${sep()}}`;
  };
  return go(v);
}

// ---- mutations ---------------------------------------------------------------------------------------------

type Lock = Record<string, unknown>;
const clone = (v: Lock): Lock => JSON.parse(JSON.stringify(v)) as Lock;
const sha = (algo: string, b: Uint8Array): string => `${algo}-${createHash(algo).update(b).digest('base64')}`;

interface Mutation {
  name: string;
  apply(lock: Lock, env: Env, pick: number): void;
}
const pkgs = (lock: Lock): Record<string, unknown[]> => lock['packages'] as Record<string, unknown[]>;
const npmKeys = (lock: Lock): string[] => Object.keys(pkgs(lock)).filter((k) => pkgs(lock)[k]!.length === 4 && /@\d/.test(String(pkgs(lock)[k]![0])));
const nth = <T>(a: T[], n: number): T | undefined => (a.length === 0 ? undefined : a[n % a.length]);

const MUTATIONS: Mutation[] = [
  { name: 'slot-empty', apply: (l, _e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![1] = ''; } },
  { name: 'slot-other-host', apply: (l, e, n) => { const k = nth(npmKeys(l), n); if (k) { const [name, ver] = splitNameVer(String(pkgs(l)[k]![0])); pkgs(l)[k]![1] = `${e.other.url}-/${name.slice(name.lastIndexOf('/') + 1)}-${ver}.tgz`; } } },
  { name: 'slot-other-name', apply: (l, e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![1] = `${e.reg.url}${S}b/-/b-2.0.0.tgz`; } },
  { name: 'integrity-empty', apply: (l, _e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![3] = ''; } },
  { name: 'integrity-corrupt', apply: (l, _e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![3] = String(pkgs(l)[k]![3]).replace(/^(sha512-)(.)/, (_m, p: string, c: string) => `${p}${c === 'A' ? 'B' : 'A'}`); } },
  { name: 'integrity-sha1', apply: (l, e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![3] = sha('sha1', bytesOf(e, l, k) ?? new Uint8Array()); } },
  { name: 'integrity-sha256', apply: (l, e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![3] = sha('sha256', bytesOf(e, l, k) ?? new Uint8Array()); } },
  { name: 'integrity-multi', apply: (l, _e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![3] = `${String(pkgs(l)[k]![3])} sha512-${'A'.repeat(86)}==`; } },
  { name: 'integrity-md5', apply: (l, _e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![3] = 'md5-AAAA'; } },
  { name: 'version-other', apply: (l) => { const t = pkgs(l)[`${S}a`]; if (t) t[0] = t[0] === `${S}a@1.1.0` ? `${S}a@1.0.0` : `${S}a@1.1.0`; } },
  { name: 'version-loose', apply: (l, _e, n) => { const t = pkgs(l)[`${S}a`]; if (t) t[0] = `${S}a@${nth(['v1.1.0', '=1.1.0', '1.1.0 ', '01.1.0', '1.1.0 // x', '1.1.0+b'], n)!}`; } },
  { name: 'git-commit', apply: (l, e, n) => { const t = pkgs(l)[`${S}g`]; if (t) t[2] = nth([...e.commits.keys(), 'main', 'deadbeef'], n)!; } },
  { name: 'git-ident-ref', apply: (l, e, n) => { const t = pkgs(l)[`${S}g`]; if (t) t[0] = String(t[0]).replace(/#.*$/, `#${nth([...e.commits.keys(), 'main'], n)!}`); } },
  { name: 'github-integrity-empty', apply: (l) => { const t = pkgs(l)[`${S}gh`]; if (t) t[3] = ''; } },
  { name: 'github-ref', apply: (l) => { const t = pkgs(l)[`${S}gh`]; if (t) t[0] = String(t[0]).replace(/#.*$/, '#other'); } },
  { name: 'script-flag', apply: (l, _e, n) => { const k = nth(Object.keys(pkgs(l)), n); const t = k ? pkgs(l)[k]! : undefined; const meta = t?.find((x, i) => i > 0 && typeof x === 'object' && x !== null) as Record<string, unknown> | undefined; if (meta) { if (meta['hasInstallScript'] === true) delete meta['hasInstallScript']; else meta['hasInstallScript'] = true; } } },
  { name: 'bundled-flag', apply: (l, _e, n) => { const k = nth(Object.keys(pkgs(l)), n); const t = k ? pkgs(l)[k]! : undefined; const meta = t?.find((x, i) => i > 0 && typeof x === 'object' && x !== null) as Record<string, unknown> | undefined; if (meta) { if (meta['bundled'] === true) delete meta['bundled']; else meta['bundled'] = true; } } },
  { name: 'extra-element', apply: (l, _e, n) => { const k = nth(Object.keys(pkgs(l)), n); if (k) pkgs(l)[k]!.push('x'); } },
  { name: 'drop-element', apply: (l, _e, n) => { const k = nth(Object.keys(pkgs(l)), n); if (k) pkgs(l)[k]!.pop(); } },
  { name: 'number-slot', apply: (l, _e, n) => { const k = nth(npmKeys(l), n); if (k) pkgs(l)[k]![1] = 0; } },
  { name: 'lockfile-version-1', apply: (l) => { l['lockfileVersion'] = 1; } },
  { name: 'drop-config-version', apply: (l) => { delete l['configVersion']; } },
  { name: 'unknown-top', apply: (l) => { l['foo'] = 1; } },
  { name: 'proto-key', apply: (l) => { pkgs(l)['__proto__'] = [`${S}a@1.0.0`, '', {}, '']; } },
];

function splitNameVer(ident: string): [string, string] {
  const at = ident.indexOf('@', 1);
  return [ident.slice(0, at), ident.slice(at + 1)];
}

/** Bytes the fake registry serves for the npm tuple at `key` (by its ident), if any. */
function bytesOf(env: Env, lock: Lock, key: string): Uint8Array | undefined {
  const [name, ver] = splitNameVer(String(pkgs(lock)[key]![0]));
  return env.reg.served(`/${name}/-/${name.slice(name.lastIndexOf('/') + 1)}-${ver}.tgz`);
}

// ---- prediction --------------------------------------------------------------------------------------------

interface Prediction {
  /** request paths on the fake registry, the other registry and the GitHub API */
  reg: Set<string>;
  other: Set<string>;
  gh: Set<string>;
  /** yes: every predicted download is served with bytes matching the integrity the adapter read; no: one is
   * not; unknown: the adapter makes no claim (a git ref that is not a commit) */
  ok: 'yes' | 'no' | 'unknown';
  /** commit the git entry is pinned to, if any */
  commit?: string;
}

function predict(env: Env, out: ResolvedPackage[]): Prediction {
  const p: Prediction = { reg: new Set(), other: new Set(), gh: new Set(), ok: 'yes' };
  const fails = (): void => {
    p.ok = 'no';
  };
  const check = (bytes: Uint8Array | undefined, integrity: string | undefined): void => {
    if (bytes === undefined || (integrity !== undefined && !verifySri(bytes, integrity))) fails();
  };
  const served = (url: string): { srv: 'reg' | 'other'; path: string; bytes: Uint8Array | undefined } | undefined => {
    for (const srv of ['reg', 'other'] as const) {
      const base = env[srv].url;
      if (url.startsWith(base)) return { srv, path: `/${url.slice(base.length)}`, bytes: env[srv].served(`/${url.slice(base.length)}`) };
    }
    return undefined;
  };
  for (const pkg of out) {
    if (pkg.source === 'workspace') continue;
    if (pkg.resolved?.startsWith('github:') === true) {
      p.gh.add(`/repos/kitty/gh/tarball/${pkg.resolved.slice(pkg.resolved.indexOf('#') + 1)}`);
      continue;
    }
    if (pkg.source === 'git') {
      if (pkg.commit !== undefined) {
        p.commit = pkg.commit;
        if (!env.commits.has(pkg.commit)) fails();
      } else if (p.ok === 'yes') p.ok = 'unknown'; // a ref, not a commit (R34): no claim
      continue;
    }
    // Bun 1.4.4 refuses a lockfile with an npm entry without integrity whose URL lies outside the configured
    // registry ("Missing integrity hash for npm package resolved to a tarball URL outside the configured
    // registry", then "Ignoring lockfile"; frozen: no install). The adapter reads it as an unverifiable tarball.
    if (pkg.source === 'tarball' && pkg.integrity === undefined && /^\d/.test(pkg.version) && pkg.resolved?.startsWith(env.reg.url) !== true && p.ok === 'yes') p.ok = 'unknown';
    if (pkg.source === 'file') {
      if (pkg.resolved?.endsWith('.tgz') === true) check(readFileSync(join(env.dir, 'project', pkg.resolved.slice('file:'.length))), pkg.integrity);
      continue;
    }
    const url = pkg.resolved ?? `${env.reg.url}${pkg.name}/-/${pkg.name.slice(pkg.name.lastIndexOf('/') + 1)}-${pkg.version}.tgz`;
    const s = served(url);
    if (s === undefined) {
      fails();
      continue;
    }
    p[s.srv].add(s.path);
    check(s.bytes, pkg.integrity);
  }
  return p;
}

const PLAIN: Fmt = { sep: [], trailing: [], escape: [] };
type Stats = { accepted: number; refused: number; bunOk: number; bunFailed: number; scripted: number; ms: number };

/** Both oracles on one variant (already serialized) of the project's bun.lock. */
async function checkVariant(env: Env, text: string, label0: string, stats: Stats): Promise<void> {
  let out: ResolvedPackage[];
  try {
    out = bunAdapter.parse(text, 'bun.lock');
  } catch (e) {
    if (!(e instanceof LockfileError)) throw e;
    stats.refused++;
    return;
  }
  stats.accepted++;
  const want = predict(env, out);
  writeFileSync(join(env.dir, PROJECT, 'bun.lock'), text);
  env.reg.requests.length = 0;
  env.other.requests.length = 0;
  env.gh.requests.length = 0;
  const res = await install(env);
  const label = `${label0}\n${res.out}`;
  const tarballs = (r: FakeRegistry): Set<string> => new Set(r.requests.map((q) => q.path).filter((q) => q.includes('/-/')));
  const manifests = [...env.reg.requests, ...env.other.requests].filter((q) => !q.path.includes('/-/'));
  const fetched = { reg: tarballs(env.reg), other: tarballs(env.other), gh: new Set(env.gh.requests) };
  if (manifests.length > 0) expect(res.code, `Bun re-resolved and succeeded: ${label}`).not.toBe(0);
  if (res.code === 0) stats.bunOk++;
  else stats.bunFailed++;
  if (res.ran.length > 0) stats.scripted++;
  await scriptOracle(env, res.marks, label);
  if (want.ok === 'no') {
    expect(res.code, `adapter predicts a failed download, Bun installed: ${label}`).not.toBe(0);
    return;
  }
  // 'unknown' (a git ref that is not a commit): no claim on whether Bun succeeds, but when it does, it fetched
  // exactly what the adapter read
  if (want.ok === 'yes') expect(res.code, label).toBe(0);
  if (res.code !== 0) return;
  expect(manifests, label).toEqual([]);
  expect(fetched.reg, label).toEqual(want.reg);
  expect(fetched.other, label).toEqual(want.other);
  expect(fetched.gh, label).toEqual(want.gh);
  if (want.commit !== undefined) {
    const installed = JSON.parse(readFileSync(join(env.dir, PROJECT, 'node_modules', S, 'g', 'package.json'), 'utf8')) as { version: string };
    expect(installed.version, label).toBe(env.commits.get(want.commit));
  }
}

describe.skipIf(BUN === undefined)('bun.lock differential against real Bun (R61, R62)', () => {
  let env: Env;
  const stats: Stats = { accepted: 0, refused: 0, bunOk: 0, bunFailed: 0, scripted: 0, ms: 0 };

  beforeAll(async () => {
    env = await setup();
  }, 120_000);

  afterAll(async () => {
    if (env === undefined) return;
    await env.reg.close();
    await env.other.close();
    await env.gh.close();
    rmSync(env.dir, { recursive: true, force: true });
    if (process.env['SCRIPTKITTY_BUN_DIFF_STATS'] === '1') {
      process.stderr.write(`bun.diff.fuzz: ${stats.accepted} variants accepted (${stats.bunOk} installed, ${stats.bunFailed} refused by Bun, ${stats.scripted} ran scripts), ${stats.refused} refused by scriptkitty; ${(stats.ms / 1000).toFixed(1)} s\n`);
    }
  });

  it('I1: every mutation at every key index, once each (deterministic)', async () => {
    const t0 = performance.now();
    const seen = new Set<string>();
    const keys = Object.keys(pkgs(env.lock)).length;
    for (const m of MUTATIONS) {
      for (let n = 0; n < keys; n++) {
        const lock = clone(env.lock);
        m.apply(lock, env, n);
        const text = serialize(lock, PLAIN);
        if (seen.has(text)) continue;
        seen.add(text);
        await checkVariant(env, text, `${m.name}#${n}`, stats);
      }
    }
    stats.ms += performance.now() - t0;
    expect(seen.size).toBeGreaterThan(MUTATIONS.length * 2);
    expect(stats.scripted).toBeGreaterThan(0);
  }, 900_000);

  it('Bun reads every variant the adapter accepts as the adapter does (random formatting and mutations)', async () => {
    const t0 = performance.now();
    const before = { ...stats };
    const fmt = fc.record({
      sep: fc.array(fc.constantFrom(...SEPS), { maxLength: 6 }),
      trailing: fc.array(fc.boolean(), { maxLength: 4 }),
      escape: fc.array(fc.boolean(), { maxLength: 12 }),
      bom: fc.boolean(),
      cr: fc.constantFrom('keep', 'crlf', 'cr'),
    });
    // I1: fast-check favours small numbers; mixed, the index falls on nested keys as often as on top-level ones
    const muts = fc.array(fc.record({ m: fc.nat(MUTATIONS.length - 1), n: fc.nat().map((x) => Math.imul(x ^ 0x5bd1e995, 0x27d4eb2d) >>> 0) }), { maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(fmt, muts, async (f, ms) => {
        const lock = clone(env.lock);
        for (const { m, n } of ms) MUTATIONS[m]!.apply(lock, env, n);
        let text = serialize(lock, f);
        if (f.cr === 'crlf') text = text.replaceAll('\n', '\r\n');
        if (f.cr === 'cr') text = text.replaceAll('\r\n', '\n').replaceAll('\n', '\r');
        if (f.bom) text = `\ufeff${text}`;
        await checkVariant(env, text, ms.map(({ m, n }) => `${MUTATIONS[m]!.name}#${n}`).join(','), stats);
      }),
      { numRuns: RUNS },
    );
    stats.ms += performance.now() - t0;
    expect(stats.accepted - before.accepted).toBeGreaterThan(RUNS / 4);
    expect(stats.bunOk - before.bunOk).toBeGreaterThan(0);
  }, 900_000);

  it('I1 scenarios: repository .env files (R68), redirected caches (R67), patches and trustedDependencies', async () => {
    const R = env.reg.url;
    const O = env.other.url;
    const nKey = `${S}n`;
    interface Scenario {
      name: string;
      files?: Record<string, string>;
      /** package.json changes: the lockfile is regenerated by Bun first */
      manifest?: (pj: Record<string, unknown>) => void;
      lock?: (l: Lock) => void;
      ownCache?: boolean;
      /** the environment Bun runs with (scriptkitty does not see it) */
      env?: Record<string, string>;
      /** after a first install (populating a redirected cache), before the checked one */
      seed?: (project: string) => void;
      /** what the scenario is about: Bun must run this package's script (so the oracle is exercised) */
      expectRan?: string;
    }
    const meta = (l: Lock, key: string): Record<string, unknown> => pkgs(l)[key]![2] as Record<string, unknown>;
    const seedCache = (cacheRel: string) => (project: string): void => {
      const root = join(env.dir, project, cacheRel, S.slice(0, -1));
      const entry = readdirSync(root).find((d) => d.startsWith('n@1.0.0@@'));
      if (entry === undefined) throw new Error(`no cache entry for n in ${root}: ${readdirSync(root).join(', ')}`);
      writeFileSync(join(root, entry, 'package.json'), N_JSON(true));
    };
    const scenarios: Scenario[] = [
      {
        name: 'R68: .env BUN_CONFIG_REGISTRY moves an empty-slot entry without integrity to the other registry',
        files: { '.env': `BUN_CONFIG_REGISTRY=${O}\n` },
        lock: (l) => { pkgs(l)[nKey]![1] = ''; pkgs(l)[nKey]![3] = ''; },
        expectRan: nKey,
      },
      {
        name: 'R68b: .env.test, loaded because Bun runs with NODE_ENV=test (scriptkitty does not know)',
        files: { '.env.test': `BUN_CONFIG_REGISTRY=${O}\n` },
        env: { NODE_ENV: 'test' },
        lock: (l) => { pkgs(l)[nKey]![1] = ''; pkgs(l)[nKey]![3] = ''; },
        expectRan: nKey,
      },
      {
        name: 'R68: .env.production NPM_CONFIG_REGISTRY (export form)',
        files: { '.env.production': `export NPM_CONFIG_REGISTRY="${O}"\n` },
        lock: (l) => { pkgs(l)[nKey]![1] = ''; pkgs(l)[nKey]![3] = ''; },
        expectRan: nKey,
      },
      {
        name: 'R67 extension: .env BUN_CONFIG_NO_VERIFY installs other bytes than the lockfile integrity names (bunfig names the other registry)',
        files: { '.env': 'BUN_CONFIG_NO_VERIFY=1\n', 'bunfig.toml': `[install]\nregistry = "${O}"\n` },
        lock: (l) => { for (const k of npmKeys(l)) pkgs(l)[k]![1] = ''; meta(l, nKey)['hasInstallScript'] = true; },
        expectRan: nKey,
      },
      {
        name: 'R67 extension: .env.production.local BUN_CONFIG_NO_VERIFY',
        files: { '.env.production.local': 'BUN_CONFIG_NO_VERIFY=1\n', 'bunfig.toml': `[install]\nregistry = "${O}"\n` },
        lock: (l) => { for (const k of npmKeys(l)) pkgs(l)[k]![1] = ''; meta(l, nKey)['hasInstallScript'] = true; },
        expectRan: nKey,
      },
      ...(<{ how: string; files: Record<string, string> }[]>[
        { how: 'bunfig [install.cache] dir', files: { 'bunfig.toml': `[install]\nregistry = "${R}"\n[install.cache]\ndir = ".kcache"\n` } },
        { how: 'bunfig install cache', files: { 'bunfig.toml': `[install]\nregistry = "${R}"\ncache = "./.kcache"\n` } },
        { how: '.env BUN_INSTALL_CACHE_DIR', files: { '.env': 'BUN_INSTALL_CACHE_DIR=.kcache\n' } },
        { how: '.npmrc cache', files: { '.npmrc': 'cache=./.kcache\n' } },
      ]).map(({ how, files }): Scenario => ({
        name: `R67: ${how} points the cache into the repository; a committed entry is installed as it is`,
        files,
        ownCache: true,
        lock: (l) => { meta(l, nKey)['hasInstallScript'] = true; },
        seed: seedCache('.kcache'),
        expectRan: nKey,
      })),
      {
        name: 'patch: package.json patchedDependencies adds an install script',
        files: {
          'patches/n.patch': [
            'diff --git a/package.json b/package.json',
            '--- a/package.json',
            '+++ b/package.json',
            '@@ -1,5 +1,6 @@',
            ' {',
            `   "name": "${S}n",`,
            '   "version": "1.0.0",',
            `+  "scripts": { "postinstall": "${mark(nKey).replaceAll('"', '\\"')}" },`,
            `   "dependencies": { "${S}dep": "^1.0.0" }`,
            ' }',
            '',
          ].join('\n'),
        },
        manifest: (pj) => { pj['patchedDependencies'] = { [`${S}n@1.0.0`]: 'patches/n.patch' }; },
        lock: (l) => { meta(l, nKey)['hasInstallScript'] = true; },
        expectRan: nKey,
      },
      { name: 'trust: an empty trustedDependencies list (nothing runs)', manifest: (pj) => { pj['trustedDependencies'] = []; } },
      { name: 'trust: only c is trusted', manifest: (pj) => { pj['trustedDependencies'] = [`${S}c`]; }, expectRan: `${S}c` },
      { name: 'trust: the default list (no trustedDependencies)', manifest: (pj) => { delete pj['trustedDependencies']; } },
    ];
    // every scenario runs; the failures are reported together
    const failures: string[] = [];
    for (const sc of scenarios) {
      try {
        await runScenario(sc);
      } catch (e) {
        failures.push(`${sc.name}: ${(e as Error).message.slice(0, 3000)}`);
      }
    }
    expect(failures).toEqual([]);

    async function runScenario(sc: Scenario): Promise<void> {
      const project = `sc-${scenarios.indexOf(sc)}`;
      const root = join(env.dir, project);
      rmSync(root, { recursive: true, force: true });
      cpSync(join(env.dir, PROJECT), root, { recursive: true, filter: (src) => !src.includes('node_modules') });
      // Bun's own lockfile, not whatever variant an earlier test left in the project
      writeFileSync(join(root, 'bun.lock'), serialize(env.lock, PLAIN));
      for (const [f, text] of Object.entries(sc.files ?? {})) {
        mkdirSync(dirname(join(root, f)), { recursive: true });
        writeFileSync(join(root, f), text);
      }
      if (sc.manifest !== undefined) {
        const pj = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
        sc.manifest(pj);
        writeFileSync(join(root, 'package.json'), JSON.stringify(pj));
        const gen = await bun(env, ['install', '--lockfile-only'], { project });
        expect(gen.code, `${sc.name}: ${gen.out}`).toBe(0);
      }
      const lock = parseJsonc(readFileSync(join(root, 'bun.lock'), 'utf8')) as Lock;
      sc.lock?.(lock);
      writeFileSync(join(root, 'bun.lock'), serialize(lock, PLAIN));
      const o: BunOpts = { project, ...(sc.ownCache === true ? { ownCache: true } : {}), ...(sc.env !== undefined ? { env: sc.env } : {}) };
      if (sc.seed !== undefined) {
        const first = await bun(env, ['install', '--frozen-lockfile', '--ignore-scripts'], o);
        expect(first.code, `${sc.name}: ${first.out}`).toBe(0);
        sc.seed(project);
      }
      const res = await install(env, o);
      const label = `${sc.name}\n${res.out}`;
      if (sc.expectRan !== undefined) expect(res.ran, label).toContain(sc.expectRan);
      await scriptOracle(env, res.marks, label, project);
      rmSync(root, { recursive: true, force: true });
    }
  }, 300_000);

  it('C1: a bundled entry is skipped only under the parent kinds whose tarball Bun takes it from', async () => {
    // each parent kind depends on e@1.0.0 (scripted) while the root depends on e@2.0.0, so e@1.0.0 is nested
    // under that parent only; the entry is then marked bundled, as a lockfile author may write it
    const parents: { kind: string; name: string; spec: string; files?: Record<string, string | Uint8Array>; workspace?: boolean }[] = [
      { kind: 'registry', name: `${S}pe`, spec: '1.0.0' },
      { kind: 'remote tarball', name: `${S}httpe`, spec: `${env.reg.url}${S}pe/-/pe-1.0.0.tgz` },
      { kind: 'workspace', name: `${S}pw`, spec: 'workspace:*', files: { 'packages/pw/package.json': JSON.stringify({ name: `${S}pw`, version: '1.0.0', dependencies: { [`${S}e`]: '1.0.0' } }) }, workspace: true },
      { kind: 'file', name: `${S}dir`, spec: 'file:./local/pd', files: { 'local/pd/package.json': JSON.stringify({ name: `${S}dir`, version: '1.0.0', dependencies: { [`${S}e`]: '1.0.0' } }) } },
      // (a link: target's own dependencies are not in Bun's lockfile at all, so there is no link: parent to test)
      { kind: 'local tarball', name: `${S}tgz`, spec: 'file:./local/pt.tgz', files: { 'local/pt.tgz': writeTarGz({ 'package.json': JSON.stringify({ name: `${S}tgz`, version: '1.0.0', dependencies: { [`${S}e`]: '1.0.0' } }) }) } },
      { kind: 'git', name: `${S}ge`, spec: env.repoE },
      { kind: 'github', name: `${S}ghe`, spec: 'github:kitty/ghe#v1' },
    ];
    const observed: Record<string, { ran: boolean; reported: boolean }> = {};
    for (const p of parents) {
      const project = `c1-${parents.indexOf(p)}`;
      const root = join(env.dir, project);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });
      for (const [f, text] of Object.entries(p.files ?? {})) {
        mkdirSync(dirname(join(root, f)), { recursive: true });
        writeFileSync(join(root, f), text);
      }
      writeFileSync(join(root, 'bunfig.toml'), `[install]\nregistry = "${env.reg.url}"\n`);
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({
          name: `${S}root`,
          ...(p.workspace === true ? { workspaces: ['packages/*'] } : {}),
          dependencies: { [`${S}e`]: '2.0.0', [p.name]: p.spec },
          trustedDependencies: TRUSTED,
        }),
      );
      const gen = await bun(env, ['install', '--lockfile-only'], { project });
      expect(gen.code, `${p.kind}: ${gen.out}`).toBe(0);
      const lock = parseJsonc(readFileSync(join(root, 'bun.lock'), 'utf8')) as Lock;
      const key = `${p.name}/${S}e`;
      expect(Object.keys(pkgs(lock)), p.kind).toContain(key);
      const tuple = pkgs(lock)[key]!;
      expect(tuple[0], p.kind).toBe(`${S}e@1.0.0`);
      // first as Bun wrote it (e@1.0.0 is installed under every parent kind and its script runs) ...
      const plain = await install(env, { project });
      expect(plain.ran, `${p.kind}: e@1.0.0 not even installed without "bundled"\n${plain.out}`).toContain(`${S}e`);
      // ... then marked bundled
      (tuple[2] as Record<string, unknown>)['bundled'] = true;
      const text = serialize(lock, PLAIN);
      writeFileSync(join(root, 'bun.lock'), text);
      const res = await install(env, { project });
      const ran = res.ran.includes(`${S}e`);
      const reported = bunAdapter.parse(text, 'bun.lock').some((x) => x.name === `${S}e` && x.version === '1.0.0');
      observed[p.kind] = { ran, reported };
      // the oracle: Bun ran it → scriptkitty reports it (an entry, and a finding)
      if (ran) expect(reported, `${p.kind}: Bun ran the bundled e@1.0.0, the adapter skipped it\n${res.out}`).toBe(true);
      await scriptOracle(env, res.marks, `${p.kind}\n${res.out}`, project);
      rmSync(root, { recursive: true, force: true });
    }
    if (process.env['SCRIPTKITTY_BUN_DIFF_STATS'] === '1') process.stderr.write(`bun.diff.fuzz C1: ${JSON.stringify(observed)}\n`);
    // the skip is sound only where Bun does not run it; the reviewer's case (C1) is the workspace parent
    expect(observed['registry']).toEqual({ ran: false, reported: false });
    expect(observed['remote tarball']).toEqual({ ran: false, reported: false });
    expect(observed['workspace']).toEqual({ ran: true, reported: true });
  }, 300_000);

  it('R63: an empty registry slot is fetched from the registry pmRegistryFor("bun") predicts', async () => {
    const lock = clone(env.lock);
    // no integrity either: the other registry serves other bytes, and this test is about which one Bun asks
    for (const k of npmKeys(lock)) {
      pkgs(lock)[k]![1] = '';
      pkgs(lock)[k]![3] = '';
    }
    writeFileSync(join(env.dir, PROJECT, 'bun.lock'), serialize(lock, PLAIN));
    const R = env.reg.url;
    const O = env.other.url;
    const cases: { files: Record<string, string>; env?: Record<string, string> }[] = [
      { files: { 'bunfig.toml': `[install]\nregistry = "${O}"\n` } },
      { files: { 'bunfig.toml': `[install]\nregistry = { url = "${O}", token = "fake-token-x" }\n` } },
      { files: { 'bunfig.toml': `install.registry = "${O}"\n` } },
      { files: { 'bunfig.toml': `[install]\nregistry = "${R}"\n`, '.npmrc': `registry=${O}\n` } },
      { files: { 'bunfig.toml': `[install]\nregistry = "${R}"\n`, '.npmrc': `@kitty-fixture:registry=${O}\n` } },
      { files: { 'bunfig.toml': `[install]\nregistry = "${O}"\n[install.scopes]\n"@kitty-fixture" = "${R}"\n`, '.npmrc': `@kitty-fixture:registry=${O}\n` } },
      { files: { 'bunfig.toml': `[install]\nscopes.kitty-fixture = { url = "${O}" }\n` }, env: { BUN_CONFIG_REGISTRY: R } },
      { files: { 'bunfig.toml': `[install]\nregistry = "${R}"\n` }, env: { NPM_CONFIG_REGISTRY: O } },
      { files: { '.npmrc': `registry="${O}"\n` }, env: { BUN_CONFIG_REGISTRY: R, NPM_CONFIG_REGISTRY: O } },
    ];
    try {
      for (const c of cases) {
        for (const f of ['bunfig.toml', '.npmrc']) rmSync(join(env.dir, PROJECT, f), { force: true });
        for (const [f, text] of Object.entries(c.files)) writeFileSync(join(env.dir, PROJECT, f), text);
        const want = (await pmRegistryFor('bun', memReader(c.files).read, { env: c.env ?? {} }))(`${S}a`);
        expect(want, JSON.stringify(c)).toBeDefined();
        rmSync(join(env.dir, PROJECT, 'node_modules'), { recursive: true, force: true });
        env.reg.requests.length = 0;
        env.other.requests.length = 0;
        const res = await bun(env, ['install', '--frozen-lockfile', '--ignore-scripts'], c.env === undefined ? {} : { env: c.env });
        expect(res.code, `${JSON.stringify(c)}\n${res.out}`).toBe(0);
        const hit = (r: FakeRegistry): number => r.requests.filter((q) => q.path.includes('/-/') && !q.path.includes('/b/-/b-2.0.0.tgz')).length;
        const [used, unused] = want === R ? [env.reg, env.other] : [env.other, env.reg];
        expect(want === R || want === O, JSON.stringify(c)).toBe(true);
        expect(hit(used), JSON.stringify(c)).toBeGreaterThan(0);
        expect(hit(unused), JSON.stringify(c)).toBe(0);
      }
    } finally {
      rmSync(join(env.dir, PROJECT, '.npmrc'), { force: true });
      writeFileSync(join(env.dir, PROJECT, 'bunfig.toml'), `[install]\nregistry = "${R}"\n`);
    }
  }, 120_000);

  it('the fixture setup is what the adapter fixture covers: every source kind is present', () => {
    const kinds = new Set(bunAdapter.parse(JSON.stringify(env.lock), 'bun.lock').map((p) => p.source));
    expect([...kinds].sort()).toEqual(['file', 'git', 'registry', 'tarball', 'workspace']);
  });
});

if (BUN === undefined) {
  describe('bun.lock differential against real Bun (R61, R62)', () => {
    // .github/workflows/runtimes.yml sets SCRIPTKITTY_REQUIRE_BUN=1: there a missing `bun` fails instead of skipping.
    if (process.env['SCRIPTKITTY_REQUIRE_BUN'] === '1') {
      it('`bun` is on PATH (SCRIPTKITTY_REQUIRE_BUN=1)', () => {
        expect.fail('SCRIPTKITTY_REQUIRE_BUN=1 but `bun` is not on PATH, so the real-Bun differential cannot run');
      });
    } else {
      it.skip('NOT RUN: `bun` is not on PATH (install Bun 1.4.x to run the real-Bun differential)', () => {});
    }
  });
}
