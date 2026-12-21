import { execFile } from 'node:child_process';
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResolvedPackage } from '../../src/core/model.js';
import { bunAdapter } from '../../src/lockfiles/bun.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { pmRegistryFor } from '../../src/registry/effective.js';
import { verifySri } from '../../src/registry/integrity.js';
import { parseJsonc } from '../../src/util/jsonc.js';
import { startFakeRegistry, type FakePkg, type FakeRegistry } from '../fake-registry/server.js';
import { memReader } from '../helpers/npm-project.js';
import { writeTarGz } from '../helpers/tar-write.js';

// R61/R62 differential oracle: real Bun (the `bun` on PATH, written against 1.4.4) installs generated bun.lock
// variants with `bun install --frozen-lockfile --ignore-scripts` (nothing runs) from a fake registry and a fake
// GitHub API. Whenever the adapter accepts a variant, Bun must read it the same way:
// - if every tarball the adapter predicts is served with bytes matching the integrity it read, Bun succeeds,
//   re-resolves nothing (no manifest request) and downloads exactly the predicted URLs; a git entry with a
//   40-hex commit installs that commit;
// - otherwise Bun fails (an integrity it checks, or a tarball that is not there);
// - and Bun never succeeds after re-resolving (that would install something no lockfile entry names).
// Variants: Bun's own lockfile, re-serialized with random comments, whitespace, trailing commas, \u escapes,
// BOM and line endings, plus mutations of what Bun fetches (registry slots, integrities, versions, git commits,
// metadata flags, tuple shapes, keys). Variants the adapter refuses are counted, not checked (stricter is fine).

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

const PKGS: FakePkg[] = [
  { name: `${S}a`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } },
  { name: `${S}a`, version: '1.1.0', files: { 'index.js': 'x' } },
  { name: `${S}b`, version: '2.0.0', files: { 'index.js': 'b' } },
  { name: `${S}c`, version: '3.0.0', scripts: { preinstall: 'node c.js' }, files: { 'c.js': 'c' } },
  { name: `${S}dep`, version: '1.0.0', files: { 'i.js': '1' } },
  { name: `${S}dep`, version: '2.0.0', files: { 'i.js': '2' } },
  { name: `${S}m`, version: '1.0.0', files: { 'm.js': 'm' }, fields: { dependencies: { [`${S}dep`]: '^1.0.0' }, bundleDependencies: [`${S}dep`] } },
  { name: `${S}n`, version: '1.0.0', files: { 'n.js': 'n' }, fields: { dependencies: { [`${S}dep`]: '^1.0.0' } } },
];

interface Env {
  dir: string;
  reg: FakeRegistry;
  /** The same packages, served at the flat `/-/<file>` layout on another port. */
  other: FakeRegistry;
  gh: { url: string; requests: string[]; close(): Promise<void> };
  /** commit → package.json version of the local git dependency. */
  commits: Map<string, string>;
  lock: Record<string, unknown>;
}

async function setup(): Promise<Env> {
  const reg = await startFakeRegistry(PKGS, { registryLayout: true });
  const other = await startFakeRegistry(PKGS);
  const ghTgz = writeTarGz({ 'package.json': JSON.stringify({ name: `${S}gh`, version: '7.0.0' }) }, { prefix: 'kitty-gh-abc1234/' });
  const ghRequests: string[] = [];
  const ghServer = createServer((req, res) => {
    ghRequests.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'application/x-gzip' });
    res.end(ghTgz);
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
  const commits = new Map<string, string>();
  const repo = join(dir, 'repo');
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'k', GIT_AUTHOR_EMAIL: 'k@example.invalid', GIT_COMMITTER_NAME: 'k', GIT_COMMITTER_EMAIL: 'k@example.invalid' };
  for (const version of ['5.0.0', '5.0.1']) {
    put('repo/package.json', JSON.stringify({ name: `${S}g`, version }));
    if (version === '5.0.0') await run('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
    await run('git', ['-C', repo, 'add', '.'], { env: gitEnv });
    await run('git', ['-C', repo, 'commit', '-q', '-m', version], { env: gitEnv });
    commits.set((await run('git', ['-C', repo, 'rev-parse', 'HEAD'], { env: gitEnv })).stdout.trim(), version);
  }
  put(
    'project/package.json',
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
    }),
  );
  put('project/packages/ws/package.json', JSON.stringify({ name: `${S}ws`, version: '1.0.0', dependencies: { [`${S}a`]: '1.0.0' } }));
  put('project/local/dir/package.json', JSON.stringify({ name: `${S}dir`, version: '1.2.3' }));
  put('project/local/linked/package.json', JSON.stringify({ name: `${S}linked`, version: '4.0.0' }));
  put('project/local/t.tgz', writeTarGz({ 'package.json': JSON.stringify({ name: `${S}tgz`, version: '1.0.0' }) }));
  put('project/bunfig.toml', `[install]\nregistry = "${reg.url}"\n`);
  const env: Env = { dir, reg, other, gh, commits, lock: {} };
  const res = await bun(env, ['install', '--lockfile-only']);
  if (res.code !== 0) throw new Error(`bun install --lockfile-only failed: ${res.out}`);
  env.lock = parseJsonc(readFileSync(join(dir, 'project', 'bun.lock'), 'utf8')) as Record<string, unknown>;
  return env;
}

/** The test's environment without the npm/Bun config variables `npm test` and CI set (Bun reads them). */
function isolatedEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(?:npm|bun)_config_/i.test(k)) out[k] = v;
  return out;
}

async function bun(env: Env, args: string[], extraEnv: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  const cache = mkdtempSync(join(env.dir, 'cache-'));
  try {
    const r = await run(BUN!, args, {
      cwd: join(env.dir, 'project'),
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...isolatedEnv(), HOME: env.dir, HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '', NO_PROXY: '127.0.0.1', GITHUB_API_URL: env.gh.url, BUN_INSTALL_CACHE_DIR: cache, DO_NOT_TRACK: '1', CI: '1', ...extraEnv },
    });
    return { code: 0, out: r.stdout + r.stderr };
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof x.code === 'number' ? x.code : 1, out: `${x.stdout ?? ''}${x.stderr ?? ''}` };
  } finally {
    rmSync(cache, { recursive: true, force: true });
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

describe.skipIf(BUN === undefined)('bun.lock differential against real Bun (R61, R62)', () => {
  let env: Env;
  const stats = { accepted: 0, refused: 0, bunOk: 0, bunFailed: 0, ms: 0 };

  beforeAll(async () => {
    env = await setup();
  }, 120_000);

  afterAll(async () => {
    if (env === undefined) return;
    await env.reg.close();
    await env.other.close();
    await env.gh.close();
    rmSync(env.dir, { recursive: true, force: true });
    if (process.env['SCRIPTKITTY_BUN_DIFF_STATS'] === '1') process.stderr.write(`bun.diff.fuzz: ${stats.accepted} variants accepted (${stats.bunOk} installed, ${stats.bunFailed} refused by Bun), ${stats.refused} refused by scriptkitty; ${(stats.ms / 1000).toFixed(1)} s\n`);
  });

  it('Bun reads every variant the adapter accepts as the adapter does', async () => {
    const t0 = performance.now();
    const fmt = fc.record({
      sep: fc.array(fc.constantFrom(...SEPS), { maxLength: 6 }),
      trailing: fc.array(fc.boolean(), { maxLength: 4 }),
      escape: fc.array(fc.boolean(), { maxLength: 12 }),
      bom: fc.boolean(),
      cr: fc.constantFrom('keep', 'crlf', 'cr'),
    });
    const muts = fc.array(fc.record({ m: fc.nat(MUTATIONS.length - 1), n: fc.nat(40) }), { maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(fmt, muts, async (f, ms) => {
        const lock = clone(env.lock);
        for (const { m, n } of ms) MUTATIONS[m]!.apply(lock, env, n);
        let text = serialize(lock, f);
        if (f.cr === 'crlf') text = text.replaceAll('\n', '\r\n');
        if (f.cr === 'cr') text = text.replaceAll('\r\n', '\n').replaceAll('\n', '\r');
        if (f.bom) text = `\ufeff${text}`;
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
        writeFileSync(join(env.dir, 'project', 'bun.lock'), text);
        rmSync(join(env.dir, 'project', 'node_modules'), { recursive: true, force: true });
        env.reg.requests.length = 0;
        env.other.requests.length = 0;
        env.gh.requests.length = 0;
        const res = await bun(env, ['install', '--frozen-lockfile', '--ignore-scripts']);
        const label = `${ms.map(({ m }) => MUTATIONS[m]!.name).join(',')}\n${res.out}`;
        const tarballs = (r: FakeRegistry): Set<string> => new Set(r.requests.map((q) => q.path).filter((q) => q.includes('/-/')));
        const manifests = [...env.reg.requests, ...env.other.requests].filter((q) => !q.path.includes('/-/'));
        if (manifests.length > 0) expect(res.code, `Bun re-resolved and succeeded: ${label}`).not.toBe(0);
        if (res.code === 0) stats.bunOk++;
        else stats.bunFailed++;
        if (want.ok === 'no') {
          expect(res.code, `adapter predicts a failed download, Bun installed: ${label}`).not.toBe(0);
          return;
        }
        if (want.ok === 'unknown') return;
        expect(res.code, label).toBe(0);
        expect(manifests, label).toEqual([]);
        expect(tarballs(env.reg), label).toEqual(want.reg);
        expect(tarballs(env.other), label).toEqual(want.other);
        expect(new Set(env.gh.requests), label).toEqual(want.gh);
        if (want.commit !== undefined) {
          const installed = JSON.parse(readFileSync(join(env.dir, 'project', 'node_modules', S, 'g', 'package.json'), 'utf8')) as { version: string };
          expect(installed.version, label).toBe(env.commits.get(want.commit));
        }
      }),
      { numRuns: RUNS },
    );
    stats.ms = performance.now() - t0;
    expect(stats.accepted).toBeGreaterThan(RUNS / 4);
    expect(stats.bunOk).toBeGreaterThan(0);
  }, 600_000);

  it('R63: an empty registry slot is fetched from the registry pmRegistryFor("bun") predicts', async () => {
    const lock = clone(env.lock);
    for (const k of npmKeys(lock)) pkgs(lock)[k]![1] = '';
    writeFileSync(join(env.dir, 'project', 'bun.lock'), serialize(lock, { sep: [], trailing: [], escape: [] }));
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
        for (const f of ['bunfig.toml', '.npmrc']) rmSync(join(env.dir, 'project', f), { force: true });
        for (const [f, text] of Object.entries(c.files)) writeFileSync(join(env.dir, 'project', f), text);
        const want = (await pmRegistryFor('bun', memReader(c.files).read, { env: c.env ?? {} }))(`${S}a`);
        expect(want, JSON.stringify(c)).toBeDefined();
        rmSync(join(env.dir, 'project', 'node_modules'), { recursive: true, force: true });
        env.reg.requests.length = 0;
        env.other.requests.length = 0;
        const res = await bun(env, ['install', '--frozen-lockfile', '--ignore-scripts'], c.env);
        expect(res.code, `${JSON.stringify(c)}\n${res.out}`).toBe(0);
        const hit = (r: FakeRegistry): number => r.requests.filter((q) => q.path.includes('/-/') && !q.path.includes('/b/-/b-2.0.0.tgz')).length;
        const [used, unused] = want === R ? [env.reg, env.other] : [env.other, env.reg];
        expect(want === R || want === O, JSON.stringify(c)).toBe(true);
        expect(hit(used), JSON.stringify(c)).toBeGreaterThan(0);
        expect(hit(unused), JSON.stringify(c)).toBe(0);
      }
    } finally {
      rmSync(join(env.dir, 'project', '.npmrc'), { force: true });
      writeFileSync(join(env.dir, 'project', 'bunfig.toml'), `[install]\nregistry = "${R}"\n`);
    }
  }, 120_000);

  it('the fixture setup is what the adapter fixture covers: every source kind is present', () => {
    const kinds = new Set(bunAdapter.parse(JSON.stringify(env.lock), 'bun.lock').map((p) => p.source));
    expect([...kinds].sort()).toEqual(['file', 'git', 'registry', 'tarball', 'workspace']);
  });
});

if (BUN === undefined) {
  describe('bun.lock differential against real Bun (R61, R62)', () => {
    it.skip('NOT RUN: `bun` is not on PATH (install Bun 1.4.x to run the real-Bun differential)', () => {});
  });
}
