/**
 * Generates test/fixtures/bun/adapter/{bun.lock,package.json,patches/…} with real Bun 1.4.4 (`bun` on PATH):
 * `bun install --lockfile-only` (resolution only: manifests, plus the remote tarball, git and GitHub sources
 * whose package.json Bun must read; nothing is built and no script runs) in a temp project whose registry is the
 * fake registry. Most packages advertise their tarball under https://registry.npmjs.org/, which Bun writes as an
 * empty registry slot; `mirror` and `flat` advertise other hosts (written as full URLs, never fetched here).
 * Sources: registry, npm alias, dev dependency, nested workspace dependency, bundled dependency, no-integrity
 * registry entry, file: directory, file: tarball, link:, workspace:, remote tarball, git (a local repository with
 * a fixed commit), github: (served through GITHUB_API_URL by a local server), plus trustedDependencies and
 * patchedDependencies. Rewritten afterwards: the ephemeral registry port (to 4873) and the temp git path.
 *
 * Regenerate: SCRIPTKITTY_REGEN_BUN=1 npx vitest run test/unit/lockfile-bun.test.ts
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startFakeRegistry, type FakePkg } from '../../fake-registry/server.js';
import { writeTarGz } from '../../helpers/tar-write.js';
import { isolatedEnv } from '../../helpers/bun-env.js';

const S = '@kitty-fixture/';
export const BUN_FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'adapter');
export const BUN_FIXTURE_PORT = '4873';
export const BUN_FIXTURE_GIT = 'git+file:///kitty-fixture/g.git';
const NPMJS = 'https://registry.npmjs.org/';
export const PATCH_FILE = `patches/${S.replace('/', '%2F')}peer@1.0.0.patch`;

/** The packages the fixture's fake registry serves. */
export const BUN_FIXTURE_PACKAGES: FakePkg[] = [
  { name: `${S}a`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } },
  { name: `${S}a`, version: '1.1.0', files: { 'index.js': 'x' } },
  { name: `${S}b`, version: '2.0.0', files: { 'index.js': 'b' } },
  { name: `${S}c`, version: '3.0.0', scripts: { preinstall: 'node c.js' }, files: { 'c.js': 'c' } },
  { name: `${S}s`, version: '1.0.0', scripts: { install: 'node s.js' }, files: { 's.js': 's' } },
  { name: `${S}dep`, version: '1.0.0', files: { 'i.js': '1' } },
  { name: `${S}dep`, version: '2.0.0', files: { 'i.js': '2' } },
  { name: `${S}opt`, version: '1.0.0', files: { 'i.js': '1' }, fields: { os: ['linux', 'darwin'], cpu: ['x64', 'arm64'] } },
  { name: `${S}peer`, version: '1.0.0', files: { 'index.js': 'module.exports = 1;\n' } },
  {
    name: `${S}m`,
    version: '1.0.0',
    scripts: { install: 'node-gyp rebuild' },
    files: { 'cli.js': '#!/usr/bin/env node\n' },
    fields: {
      dependencies: { [`${S}dep`]: '^1.0.0' },
      optionalDependencies: { [`${S}opt`]: '1.0.0' },
      peerDependencies: { [`${S}peer`]: '^1.0.0', [`${S}peer2`]: '^1.0.0' },
      peerDependenciesMeta: { [`${S}peer2`]: { optional: true } },
      bin: { 'kitty-m': 'cli.js' },
      os: ['!win32'],
      cpu: 'x64',
      libc: ['glibc'],
      bundleDependencies: [`${S}dep`],
    },
  },
  { name: `${S}mirror`, version: '1.0.0', files: { 'i.js': 'm' }, tarballUrl: `https://mirror.kitty-fixture.invalid/${S}mirror/-/mirror-1.0.0.tgz` },
  { name: `${S}flat`, version: '1.0.0', files: { 'i.js': 'f' }, tarballUrl: 'https://cdn.kitty-fixture.invalid/flat.tgz' },
  { name: `${S}noint`, version: '1.0.0', files: { 'i.js': 'n' }, omitManifestIntegrity: true },
];

export async function regenerateBunFixture(): Promise<string> {
  const r = await startFakeRegistry(BUN_FIXTURE_PACKAGES, { registryLayout: true, tarballBase: NPMJS });
  // GitHub's tarball API: `<GITHUB_API_URL>/repos/<owner>/<repo>/tarball/<ref>`, one archive whatever the ref
  const ghTarball = writeTarGz(
    { 'package.json': JSON.stringify({ name: `${S}gh`, version: '7.0.0', scripts: { install: 'node i.js' } }), 'i.js': '1' },
    { prefix: 'kitty-gh-abc1234/' },
  );
  const gh = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/x-gzip' });
    res.end(ghTarball);
  });
  await new Promise<void>((resolve) => gh.listen(0, '127.0.0.1', resolve));
  const dir = mkdtempSync(join(tmpdir(), 'kitty-bun-'));
  const run = promisify(execFile);
  try {
    const put = (rel: string, text: string | Uint8Array): void => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    // a git repository with a reproducible commit
    const repo = join(dir, 'repo');
    put('repo/package.json', JSON.stringify({ name: `${S}g`, version: '5.0.0', scripts: { postinstall: 'node g.js' } }));
    put('repo/g.js', '1');
    const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'kitty', GIT_AUTHOR_EMAIL: 'kitty@example.invalid', GIT_COMMITTER_NAME: 'kitty', GIT_COMMITTER_EMAIL: 'kitty@example.invalid', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' };
    await run('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
    await run('git', ['-C', repo, 'add', '.'], { env: gitEnv });
    await run('git', ['-C', repo, 'commit', '-q', '-m', 'g'], { env: gitEnv });

    const pkg = {
      name: `${S}root`,
      version: '0.0.0',
      private: true,
      workspaces: ['packages/*'],
      dependencies: {
        [`${S}a`]: '^1.0.0',
        [`${S}alias`]: `npm:${S}b@^2.0.0`,
        [`${S}c`]: '^3.0.0',
        [`${S}m`]: '1.0.0',
        [`${S}peer`]: '1.0.0',
        [`${S}mirror`]: '1.0.0',
        [`${S}flat`]: '1.0.0',
        [`${S}noint`]: '1.0.0',
        [`${S}dir`]: 'file:./local/dir',
        [`${S}linked`]: 'link:./local/linked',
        [`${S}ws`]: 'workspace:*',
        [`${S}http`]: `${r.url}${S}a/-/a-1.1.0.tgz`,
        [`${S}tgz`]: 'file:./local/t-1.0.0.tgz',
        [`${S}g`]: `git+file://${repo}`,
        [`${S}gh`]: 'github:kitty/gh#v1',
      },
      devDependencies: { [`${S}s`]: '1.0.0' },
      trustedDependencies: [`${S}c`, `${S}dir`],
      patchedDependencies: { [`${S}peer@1.0.0`]: PATCH_FILE },
    };
    put('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
    put('packages/ws/package.json', JSON.stringify({ name: `${S}ws`, version: '1.0.0', dependencies: { [`${S}a`]: '1.0.0' } }));
    put('local/dir/package.json', JSON.stringify({ name: `${S}dir`, version: '1.2.3', scripts: { postinstall: 'node x.js' } }));
    put('local/linked/package.json', JSON.stringify({ name: `${S}linked`, version: '4.0.0' }));
    put('local/t-1.0.0.tgz', writeTarGz({ 'package.json': JSON.stringify({ name: `${S}tgz`, version: '1.0.0' }) }));
    const patch = ['diff --git a/index.js b/index.js', '--- a/index.js', '+++ b/index.js', '@@ -1 +1 @@', '-module.exports = 1;', '+module.exports = 2;', ''].join('\n');
    put(PATCH_FILE, patch);
    put('bunfig.toml', `[install]\nregistry = "${r.url}"\n`);
    // the fake registry runs in this process: spawn asynchronously, and keep proxies away from 127.0.0.1
    const env = regenEnv(dir, `http://127.0.0.1:${(gh.address() as AddressInfo).port}`);
    await run('bun', ['install', '--lockfile-only'], { cwd: dir, env, encoding: 'utf8' });
    const port = new URL(r.url).port;
    const lock = readFileSync(join(dir, 'bun.lock'), 'utf8')
      .replaceAll(`127.0.0.1:${port}`, `127.0.0.1:${BUN_FIXTURE_PORT}`)
      .replaceAll(`git+file://${repo}`, BUN_FIXTURE_GIT);
    const manifest = readFileSync(join(dir, 'package.json'), 'utf8')
      .replaceAll(`127.0.0.1:${port}`, `127.0.0.1:${BUN_FIXTURE_PORT}`)
      .replaceAll(`git+file://${repo}`, BUN_FIXTURE_GIT);
    mkdirSync(join(BUN_FIXTURE_DIR, 'patches'), { recursive: true });
    writeFileSync(join(BUN_FIXTURE_DIR, 'bun.lock'), lock);
    writeFileSync(join(BUN_FIXTURE_DIR, 'package.json'), manifest);
    writeFileSync(join(BUN_FIXTURE_DIR, PATCH_FILE), patch);
    return lock;
  } finally {
    await r.close();
    await new Promise<void>((resolve) => gh.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * m3: the environment of the regen's Bun child: none of the caller's npm/Bun install config (isolatedEnv), its own
 * HOME (no ~/.npmrc or ~/.bunfig.toml; USERPROFILE too, the home Bun reads on Windows), its own cache, and no proxy
 * for the in-process fake registry.
 */
export function regenEnv(dir: string, githubApiUrl: string): Record<string, string | undefined> {
  return {
    ...isolatedEnv(),
    HOME: dir,
    USERPROFILE: dir,
    HTTP_PROXY: '',
    HTTPS_PROXY: '',
    http_proxy: '',
    https_proxy: '',
    NO_PROXY: '127.0.0.1',
    GITHUB_API_URL: githubApiUrl,
    BUN_INSTALL_CACHE_DIR: join(dir, '.cache'),
    DO_NOT_TRACK: '1',
  };
}

