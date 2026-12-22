/**
 * Task 24: the standalone binaries (`npm run compile`) and the workflows around them: release.yml (tag → binaries,
 * SHA256SUMS, provenance attestations, GitHub release, npm trusted publishing), runtimes.yml (Bun and Deno),
 * dogfood.yml and codeql.yml. The generic workflow rules (permissions {}, SHA-pinned actions, no `${{ }}` in run
 * steps, checkout without credentials) are in action.test.ts; these tests pin what each workflow is for.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { VERSION } from '../../src/version.js';
import { findPinnedBun } from '../helpers/bun-env.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string>; repository?: { type: string; url: string } };

type Step = { id?: string; name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Job = {
  permissions?: Record<string, string>;
  needs?: string | string[];
  environment?: string;
  if?: string;
  outputs?: Record<string, string>;
  steps: Step[];
};
type Workflow = { on: Record<string, unknown>; permissions: unknown; jobs: Record<string, Job> };
const load = (rel: string): Workflow => parse(read(rel)) as Workflow;
const runs = (job: Job): string => job.steps.map((s) => s.run ?? '').join('\n');
const uses = (job: Job, action: string): Step[] => job.steps.filter((s) => s.uses?.startsWith(`${action}@`) === true);
const needs = (job: Job): string[] => (job.needs === undefined ? [] : Array.isArray(job.needs) ? job.needs : [job.needs]);

const TARGETS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'windows-x64'] as const;
const BINARIES = TARGETS.map((t) => `scriptkitty-${t}${t.startsWith('windows') ? '.exe' : ''}`);
// The official Bun 1.4.4 release archives the binaries are compiled from (SHASUMS256.txt of bun-v1.4.4).
const BUN_ZIPS: Record<string, string> = {
  'bun-linux-x64.zip': 'bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c',
  'bun-linux-aarch64.zip': 'baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e',
  'bun-darwin-x64.zip': '50a3491f73abc2fe81673171a85762d3bc2cc1680ccecadd983de99adf77977e',
  'bun-darwin-aarch64.zip': 'c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510',
  'bun-windows-x64.zip': 'cd2c0fccc78f3ede1f50ca827a15f063eda13d4d150a3d0674f4f6e323d864a5',
};

const tmpRoot = mkdtempSync(join(tmpdir(), 'sk-release-'));
let seq = 0;
const newDir = (tag: string): string => {
  const d = join(tmpRoot, `${tag}-${seq++}`);
  mkdirSync(d, { recursive: true });
  return d;
};
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

describe('standalone binaries (npm run compile)', () => {
  const COMPILE =
    'bun build hook/src/main.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig ' +
    '--no-compile-autoload-tsconfig --no-compile-autoload-package-json';

  it('compiles the hook entry (the whole CLI) and never autoloads .env, bunfig.toml, tsconfig.json or package.json', () => {
    // A binary runs inside the checkout it analyses: with Bun's defaults, the checkout's bunfig.toml (preload = any
    // script) and .env would run code and set variables in it. The hook entry is main() and its exit code, no more.
    expect(pkg.scripts['compile']).toBe(COMPILE);
    expect(read('hook/src/main.ts')).toContain("process.exitCode = await main(process.argv.slice(2), defaultIo());");
  });

  it('the npm package names this repository (npm provenance requires it)', () => {
    expect(pkg.repository).toEqual({ type: 'git', url: 'git+https://github.com/ahmadjehad2000/scriptkitty.git' });
  });

  // POSIX only: the output names below carry no .exe (CI compiles and runs these on Linux, in runtimes.yml)
  const bun = process.platform === 'win32' ? undefined : findPinnedBun();
  const flags = COMPILE.split(' ').filter((a) => a.startsWith('--'));

  it.skipIf(bun === undefined)('a binary built with those flags ignores a planted .env and bunfig.toml preload', () => {
    const dir = newDir('probe');
    writeFileSync(join(dir, 'probe.ts'), 'console.log(JSON.stringify({ env: process.env.KITTY_PROBE ?? null, preload: (globalThis as Record<string, unknown>).kittyPreload ?? null }));\n');
    execFileSync(bun!, ['build', join(dir, 'probe.ts'), ...flags, '--outfile', join(dir, 'probe')], { stdio: 'pipe' });
    const checkout = newDir('checkout');
    writeFileSync(join(checkout, '.env'), 'KITTY_PROBE=from-dotenv\n');
    writeFileSync(join(checkout, 'preload.ts'), '(globalThis as Record<string, unknown>).kittyPreload = "ran";\n');
    writeFileSync(join(checkout, 'bunfig.toml'), 'preload = ["./preload.ts"]\n');
    const out = execFileSync(join(dir, 'probe'), [], { cwd: checkout, encoding: 'utf8', env: { PATH: process.env['PATH'] } });
    expect(JSON.parse(out)).toEqual({ env: null, preload: null });
  });

  it.skipIf(bun === undefined)('the compiled CLI prints its version, exits 2 on a usage error, and runs no checkout preload', () => {
    const dir = newDir('cli');
    const exe = join(dir, 'scriptkitty');
    execFileSync(bun!, ['run', 'compile', '--', '--outfile', exe], { cwd: root, stdio: 'pipe' });
    const checkout = newDir('checkout');
    writeFileSync(join(checkout, 'preload.ts'), 'require("node:fs").writeFileSync("PRELOAD-RAN", "");\n');
    writeFileSync(join(checkout, 'bunfig.toml'), 'preload = ["./preload.ts"]\n');
    expect(execFileSync(exe, ['--version'], { cwd: checkout, encoding: 'utf8' }).trim()).toBe(VERSION);
    const bad = spawnSync(exe, ['no-such-command'], { cwd: checkout, encoding: 'utf8' });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('unknown command');
    expect(existsSync(join(checkout, 'PRELOAD-RAN'))).toBe(false);
  });
});

describe('release.yml', () => {
  const wf = load('.github/workflows/release.yml');
  const text = read('.github/workflows/release.yml');
  const { build, attest, 'github-release': ghRelease, 'npm-publish': publish } = wf.jobs;

  it('runs only on a pushed v* tag, with jobs build → attest → github-release → npm-publish', () => {
    expect(wf.on).toEqual({ push: { tags: ['v*'] } });
    expect(Object.keys(wf.jobs).sort()).toEqual(['attest', 'build', 'github-release', 'npm-publish']);
    expect(needs(attest!)).toEqual(['build']);
    expect(needs(ghRelease!).sort()).toEqual(['attest', 'build']);
    expect(needs(publish!).sort()).toEqual(['attest', 'build', 'github-release']);
  });

  it('least privilege: each job its own permissions; write access only where it is used', () => {
    expect(wf.permissions).toEqual({});
    expect(build!.permissions).toEqual({ contents: 'read' });
    expect(attest!.permissions).toEqual({ 'id-token': 'write', attestations: 'write' });
    expect(ghRelease!.permissions).toEqual({ contents: 'write' });
    expect(publish!.permissions).toEqual({ 'id-token': 'write' });
  });

  it('builds from the tag commit: checks out github.sha and requires tag = v<package.json version> = v<VERSION>', () => {
    const co = uses(build!, 'actions/checkout');
    expect(co).toHaveLength(1);
    expect(co[0]!.with).toEqual({ ref: '${{ github.sha }}', 'fetch-depth': 0, 'persist-credentials': false });
    for (const other of [attest!, ghRelease!, publish!]) expect(uses(other, 'actions/checkout')).toEqual([]);
    const r = runs(build!);
    expect(r).toContain('test "$REF_TYPE" = tag');
    expect(r).toContain('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"');
    expect(r).toContain('require("./package.json").version');
    expect(r).toContain('src/version.ts');
  });

  it('build fails closed unless the tagged commit is an ancestor of origin/main (fetched explicitly), before any other work', () => {
    const i = build!.steps.findIndex((s) => s.name === 'The tagged commit is on main');
    expect(i).toBeGreaterThan(0);
    const step = build!.steps[i]!;
    // the tag reaches the shell only through env:, never as ${{ }} inside run:
    expect(step.env).toEqual({ TAG: '${{ github.ref_name }}' });
    expect(step.run).not.toContain('${{');
    expect(step.run).toContain('set -euo pipefail');
    expect(step.run).toContain('git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main');
    expect(step.run).toContain('if ! git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/main; then');
    expect(step.run).toMatch(/exit 1\n\s*fi/);
    expect(i).toBeLessThan(build!.steps.findIndex((s) => s.run === 'npm ci --ignore-scripts'));
  });

  it('release.yml points maintainers at docs/release.md, which records the settings it depends on', () => {
    expect(text.split('\n')[0]).toBe('# Maintainers: read docs/release.md first. Without its repository and npm settings the publish job runs unprotected.');
    const doc = read('docs/release.md');
    for (const s of [
      'Environment `release`',
      'Required reviewers',
      'Deployment branches and tags',
      'tag ruleset',
      'v*',
      'trusted publisher',
      '`release.yml`',
      'first publish',
      'gh attestation verify',
      'SHA256SUMS',
      'runs unprotected',
    ]) expect(doc, s).toContain(s);
  });

  it('build: no install scripts, tests with real Bun, every binary from a SHA-256-pinned official Bun archive', () => {
    const r = runs(build!);
    expect(r).toContain('npm ci --ignore-scripts');
    expect(r).toContain('npm run typecheck');
    expect(build!.steps.find((s) => s.run === 'npm test')?.env).toEqual({ SCRIPTKITTY_REQUIRE_BUN: '1' });
    for (const [zip, sum] of Object.entries(BUN_ZIPS)) expect(r).toContain(`${sum}  ${zip}`);
    expect(r).toContain('https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/$zip');
    expect(r).toContain('sha256sum -c -');
    expect(r).toContain('npm run compile -- --target="bun-${t%%:*}" --compile-executable-path="$d/${t#*:}"');
    for (const t of TARGETS) expect(r).toMatch(new RegExp(`(^|\\s)${t}:bun-`));
    expect(r).toContain('out/scriptkitty-linux-x64 --version');
    expect(r).toContain(`sha256sum ${BINARIES.join(' ')} > SHA256SUMS`);
    expect(r).toContain('npm pack --json --ignore-scripts --pack-destination out');
  });

  it('build: the npm tarball name comes from npm pack --json, never a hard-coded name (a scoped package packs to <scope>-<name>-<version>.tgz)', () => {
    const step = build!.steps.find((s) => s.id === 'pack');
    expect(step?.name).toBe('npm tarball');
    const r = step!.run!;
    expect(r).toContain('npm pack --json --ignore-scripts --pack-destination out > "$RUNNER_TEMP/pack.json"');
    expect(r).toContain('r[0].filename');
    expect(r).not.toMatch(/scriptkitty-\$\(|\.tgz"/);
    expect(r).toContain('test -f "out/$f"');
    expect(r).toContain('echo "tarball=$f" >> "$GITHUB_OUTPUT"');
  });

  it('attest: every binary and SHA256SUMS get a build provenance attestation', () => {
    const a = uses(attest!, 'actions/attest-build-provenance');
    expect(a).toHaveLength(1);
    const subjects = String(a[0]!.with?.['subject-path']).trim().split('\n');
    expect(subjects.sort()).toEqual([...BINARIES, 'SHA256SUMS'].map((f) => `out/${f}`).sort());
    expect(runs(attest!)).toContain('sha256sum -c SHA256SUMS');
  });

  it('github-release: uploads the binaries and SHA256SUMS with gh, after checking the sums', () => {
    const r = runs(ghRelease!);
    expect(r).toContain('sha256sum -c SHA256SUMS');
    expect(r).toContain('gh release create "$TAG" --repo "$GITHUB_REPOSITORY" --verify-tag');
    for (const f of [...BINARIES, 'SHA256SUMS']) expect(r).toContain(f);
    expect(r).toContain('gh attestation verify');
  });

  it('npm-publish: trusted publishing behind the release environment, provenance, the built tarball, no scripts, no token', () => {
    expect(publish!.environment).toBe('release');
    const r = runs(publish!);
    expect(r).toContain('npm publish "./out/$TARBALL" --provenance --access public --ignore-scripts');
    expect(r).toContain('echo "$TARBALL_SHA256  ./out/$TARBALL" | sha256sum -c -');
    // npm-package-arg reads a bare `out/x.tgz` as a GitHub `user/repo` shorthand (git ls-remote over ssh): a file spec
    // must start with ./, /, ~/ or a drive letter.
    const publishArgs = [...r.matchAll(/npm publish\s+("[^"]+"|\S+)/g)].map((m) => m[1]!.replace(/^"|"$/g, ''));
    expect(publishArgs.length).toBeGreaterThan(0);
    for (const a of publishArgs) expect(a, `npm publish ${a}`).toMatch(/^\.\//);
    // the first-publish bootstrap in docs/release.md passes the same kind of argument
    for (const m of read('docs/release.md').matchAll(/npm publish\s+(\S+)/g)) expect(m[1], `docs/release.md: npm publish ${m[1]}`).toMatch(/^\.\//);
    expect(build!.outputs).toEqual({ tarball: '${{ steps.pack.outputs.tarball }}', 'tarball-sha256': '${{ steps.pack.outputs.sha256 }}' });
    // trusted publishing: an OIDC token, never a stored npm token
    expect(text).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|secrets\./);
    for (const s of publish!.steps) expect(s.with?.['registry-url']).toBeUndefined();
  });
});

describe('runtimes.yml', () => {
  const wf = load('.github/workflows/runtimes.yml');
  const text = read('.github/workflows/runtimes.yml');
  const dist = read('.github/workflows/dist-check.yml');

  it('a Bun job and a Deno job, read-only', () => {
    expect(Object.keys(wf.jobs).sort()).toEqual(['bun', 'deno']);
    for (const job of Object.values(wf.jobs)) expect(job.permissions).toEqual({ contents: 'read' });
  });

  it('bun: the pinned Bun on PATH, install without scripts, the suite on the Bun runtime with the real-Bun differential required', () => {
    const bun = wf.jobs['bun']!;
    const r = runs(bun);
    expect(r).toContain('echo "bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c  $d/bun.zip" | sha256sum -c -');
    expect(dist).toContain('bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c');
    expect(r).toContain('echo "$d/bun-linux-x64" >> "$GITHUB_PATH"');
    expect(r).toContain('bun install --frozen-lockfile --ignore-scripts');
    const suite = bun.steps.find((s) => s.run?.startsWith('bun x --bun vitest run') === true);
    expect(suite?.env).toEqual({ SCRIPTKITTY_REQUIRE_BUN: '1' });
    // the Yarn 1 oracle is Yarn's own code, which runs on Node (on Bun its url.parse routes hosts differently)
    expect(suite?.run).toBe('bun x --bun vitest run --exclude test/unit/lockfile-yarn-classic.test.ts --exclude test/fuzz/yarn-classic.diff.fuzz.test.ts --exclude test/unit/yarn1-resolved.diff.test.ts');
    expect(r).toContain('bun --no-env-file --config=/dev/null "$GITHUB_WORKSPACE/bin/scriptkitty.js" check');
    expect(r).toContain('npm run compile -- --target=bun-linux-x64');
  });

  it('deno: least-privilege flags (never -A or a bare --allow-run / --allow-net), same findings as Node', () => {
    const r = runs(wf.jobs['deno']!);
    expect(r).toContain(
      'deno run --no-prompt --allow-read --allow-env --allow-sys=homedir --allow-run=git --allow-net=127.0.0.1 "$GITHUB_WORKSPACE/bin/scriptkitty.js" check',
    );
    expect(r).not.toMatch(/\s-A\b|--allow-all|--allow-run(\s|$)|--allow-net(\s|$)|--allow-write|--allow-ffi|--allow-sys(\s|$)/m);
    expect(text).toContain('96d071a7efe3104f3aab665ea4cfd7be8268a9b0e1ecdb4648b0108da91dd909');
  });
});

describe('dogfood.yml', () => {
  const wf = load('.github/workflows/dogfood.yml');
  const job = Object.values(wf.jobs)[0]!;

  it('our own lockfile: every install script pinned (check --fail-on any), runtime dependencies script-free', () => {
    expect(Object.keys(wf.jobs)).toHaveLength(1);
    expect(job.permissions).toEqual({ contents: 'read' });
    const r = runs(job);
    expect(r).toContain('npm ci --ignore-scripts');
    expect(r).toContain('node bin/scriptkitty.js check --fail-on any');
    expect(r).toContain('npm ls --omit=dev --all --parseable');
    expect(existsSync(join(root, 'scriptkitty.lock.json'))).toBe(true);
  });
});

describe('codeql.yml', () => {
  const wf = load('.github/workflows/codeql.yml');

  it('javascript-typescript, security-events: write only on the analyse job', () => {
    expect(Object.keys(wf.jobs)).toEqual(['analyze']);
    const job = wf.jobs['analyze']!;
    expect(job.permissions).toEqual({ contents: 'read', 'security-events': 'write' });
    expect(uses(job, 'github/codeql-action/init')[0]!.with?.['languages']).toBe('javascript-typescript');
    expect(uses(job, 'github/codeql-action/analyze')).toHaveLength(1);
  });
});
