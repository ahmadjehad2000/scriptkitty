/**
 * The pre-commit hook (.pre-commit-hooks.yaml) and how it is packaged (R97).
 *
 * `language: node` makes pre-commit install the hook repository from git: `npm install` in the clone, `npm pack`,
 * then `npm install -g <tarball>`. dist/ is gitignored and the repo .npmrc sets ignore-scripts=true, so nothing
 * builds it there: the hook runs the committed self-contained bundle hook/scriptkitty.mjs (bin scriptkitty-hook)
 * instead. These tests pin the hook definition, the packaging, and the bundle run on its own (no node_modules).
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { startFakeRegistry, type FakePkg, type FakeRegistry } from '../fake-registry/server.js';
import { npmProject, type Files } from '../helpers/npm-project.js';
import type { Dep } from '../scenarios.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8');
const BUNDLE = 'hook/scriptkitty.mjs';
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'deno.lock', 'scriptkitty.lock.json'];

interface Hook {
  id: string;
  name: string;
  entry: string;
  language: string;
  files: string;
  pass_filenames: boolean;
  [k: string]: unknown;
}
const hooks = parse(read('.pre-commit-hooks.yaml')) as Hook[];
const hook = hooks[0]!;
const warmHook = hooks[1]!;
const pkg = JSON.parse(read('package.json')) as {
  bin: Record<string, string>;
  files: string[];
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
};

const tmpRoot = mkdtempSync(join(tmpdir(), 'sk-precommit-'));
let seq = 0;
const newDir = (tag: string): string => {
  const d = join(tmpRoot, `${tag}-${seq++}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const open: FakeRegistry[] = [];
afterAll(async () => {
  await Promise.all(open.map((r) => r.close()));
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe('.pre-commit-hooks.yaml', () => {
  it('defines exactly the scriptkitty hook (R97a: language script, the committed bundle, no npm install)', () => {
    expect(hooks).toHaveLength(2);
    expect(hook).toEqual({
      id: 'scriptkitty',
      name: 'scriptkitty',
      description: expect.any(String),
      entry: 'hook/scriptkitty.mjs check --base HEAD --offline --fail-on',
      language: 'script',
      files: '(^|/)(package-lock\\.json|npm-shrinkwrap\\.json|pnpm-lock\\.yaml|yarn\\.lock|bun\\.lock|deno\\.lock|scriptkitty\\.lock\\.json)$',
      pass_filenames: false,
    });
  });

  it('R99: defines the manual scriptkitty-warm-cache hook: the same bundle, online, no --fail-on, always run', () => {
    expect(warmHook).toEqual({
      id: 'scriptkitty-warm-cache',
      name: 'scriptkitty (warm the cache)',
      description: expect.any(String),
      entry: 'hook/scriptkitty.mjs check',
      language: 'script',
      stages: ['manual'],
      always_run: true,
      pass_filenames: false,
    });
    expect(warmHook.entry.split(' ')[0]).toBe(hook.entry.split(' ')[0]);
    expect(warmHook.entry).not.toMatch(/--offline|--fail-on/);
  });

  const files = new RegExp(hook.files);
  it.each(LOCKFILES)('files matches %s at the root and in a subdirectory', (name) => {
    expect(files.test(name)).toBe(true);
    expect(files.test(`packages/app/${name}`)).toBe(true);
  });

  it.each(['package.json', 'packages/app/package.json', 'my-package-lock.json', 'package-lock.json.orig', 'yarn.lock/x', 'bun.lockb', 'deno.jsonc', 'scriptkitty.lock.json.bak'])(
    'files does not match %s',
    (name) => {
      expect(files.test(name)).toBe(false);
    },
  );

  it('the entry is a committed, executable file outside dist/ (pre-commit runs it from the hook repo checkout)', () => {
    const target = hook.entry.split(' ')[0]!;
    expect(target).toBe(BUNDLE);
    const staged = execFileSync('git', ['ls-files', '-s', '--', target], { cwd: root, encoding: 'utf8' }).trim();
    expect(staged).toMatch(new RegExp(`^100755 [0-9a-f]{40} 0\\t${target.replace('.', '\\.')}$`));
    expect(spawnSync('git', ['check-ignore', '-q', '--', target], { cwd: root }).status).toBe(1);
  });
});

describe('packaging (R97)', () => {
  it('leaves the npm package as it was (scriptkitty bin, files) and adds a bundle:hook script', () => {
    expect(pkg.bin).toEqual({ scriptkitty: 'bin/scriptkitty.js' });
    expect(pkg.files).toEqual(['bin', 'dist', 'schema']);
    expect(pkg.scripts['bundle:hook']).toBe('bun build hook/src/main.ts --target=node --outfile hook/scriptkitty.mjs --minify-syntax');
    expect(pkg.dependencies).toEqual({ yaml: '2.9.1' });
  });

  it('dist-check rebuilds the hook bundle and requires no diff', () => {
    const wf = parse(read('.github/workflows/dist-check.yml')) as { jobs: Record<string, { steps: { run?: string }[] }> };
    const runs = Object.values(wf.jobs).flatMap((j) => j.steps.map((s) => s.run ?? ''));
    expect(runs).toContain('npm run bundle:action');
    expect(runs).toContain('npm run bundle:hook');
    const diff = runs.find((r) => r.includes('git diff --exit-code') && r.includes('hook'));
    expect(diff).toContain('git diff --exit-code -- hook');
    expect(diff).toContain('test -z "$(git status --porcelain -- hook)"');
  });
});

describe('docs/pre-commit.md', () => {
  const doc = read('docs/pre-commit.md');
  const command = hook.entry.replace(/^\S+ /, 'scriptkitty ');

  it('covers pre-commit, husky and lefthook with the hook command', () => {
    expect(command).toBe('scriptkitty check --base HEAD --offline --fail-on');
    expect(doc).toContain('      - id: scriptkitty\n');
    expect(doc).toContain('`.husky/pre-commit`');
    expect(doc).toContain('`lefthook.yml`');
    expect(doc.split(`npx --no -- ${command}`)).toHaveLength(3);
  });

  it('husky filters on exactly the hook files pattern; lefthook globs name the same files', () => {
    expect(doc).toContain(`grep -Eq '${hook.files}'`);
    const names = LOCKFILES.join(',');
    expect(doc).toContain(`- "{${names}}"`);
    expect(doc).toContain(`- "**/{${names}}"`);
  });

  it('explains --offline, INCOMPLETE and exit 3, and how to warm the cache', () => {
    expect(doc).toMatch(/INCOMPLETE/);
    expect(doc).toMatch(/exits \*\*3\*\*/);
  });

  it('R99: pre-commit users warm the cache with the manual hook, added to their config', () => {
    expect(doc).toContain('pre-commit run --hook-stage manual scriptkitty-warm-cache');
    expect(doc).toContain('      - id: scriptkitty\n      - id: scriptkitty-warm-cache\n');
  });

  it('R99: never a floating version: every npx runs the installed copy (--no), and scriptkitty is an exact-pinned devDependency', () => {
    // Every npx in a code block (the commands users copy).
    const blocks = [...doc.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((m) => m[1]!).join('\n');
    const npx = [...blocks.matchAll(/\bnpx\b.*/g)].map((m) => m[0]);
    expect(npx).toHaveLength(3);
    for (const line of npx) expect(line, line).toMatch(/^npx --no(-install)? (-- )?scriptkitty /);
    expect(doc).toContain('npm install --save-dev --save-exact scriptkitty');
    expect(doc).not.toMatch(/scriptkitty@(latest|\^|~)/);
  });
});

describe('hook/scriptkitty.mjs', () => {
  const text = (): string => read(BUNDLE);

  it('is a node script with LF line endings', () => {
    expect(text().startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(text()).not.toContain('\r');
  });

  it('is self-contained: it loads only Node builtins (yaml is inlined)', () => {
    const t = text();
    const specs = [
      ...t.matchAll(/\bfrom\s*["']([^"']+)["']/g),
      ...t.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
      // yaml's CommonJS code goes through Bun's `__require` (createRequire): bare builtin names such as "buffer".
      ...t.matchAll(/require\s*\(\s*["']([^"']+)["']\s*\)/g),
      ...t.matchAll(/^import\s*["']([^"']+)["']/gm),
    ].map((m) => m[1]!);
    expect(specs.length).toBeGreaterThan(0);
    for (const s of specs) expect(builtinModules.includes(s.replace(/^node:/, '')), s).toBe(true);
    expect(specs).toContain('node:child_process');
    expect(t).toContain('// node_modules/yaml/dist/');
  });

  const bun = findBun();
  it.skipIf(bun === undefined)('matches a fresh bundle:hook build of the sources (with the pinned bun 1.4.4 only)', () => {
    const out = join(newDir('rebuild'), 'scriptkitty.mjs');
    execFileSync(bun!, ['build', 'hook/src/main.ts', '--target=node', '--outfile', out, '--minify-syntax'], { cwd: root, stdio: 'pipe' });
    expect(readFileSync(out, 'utf8')).toBe(text());
  });
});

describe('the bundle run on its own (copied alone, no node_modules)', () => {
  const alone = join(newDir('alone'), 'scriptkitty.mjs');
  beforeAll(() => copyFileSync(join(root, BUNDLE), alone));

  interface Run {
    code: number;
    out: string;
    err: string;
  }
  // Async: the fake registry answers from this process while the bundle runs.
  const runBundle = (args: string[], cwd: string, cache: string): Promise<Run> =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [alone, ...args],
        { cwd, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', SYSTEMROOT: process.env['SYSTEMROOT'] ?? '', HOME: cache, XDG_CACHE_HOME: cache, NO_COLOR: '1' } },
        (e, out, err) => resolve({ code: e === null ? 0 : typeof e.code === 'number' ? e.code : -1, out, err }),
      );
    });
  const HOOK_ARGS = hook.entry.split(' ').slice(1);

  const PLAIN: FakePkg = { name: '@kitty-fixture/plain', version: '1.0.0', files: { 'index.js': 'module.exports = 1;\n' } };
  const SCRIPTED: FakePkg = {
    name: '@kitty-fixture/scripted',
    version: '1.0.0',
    scripts: { postinstall: 'node setup.js' },
    files: { 'setup.js': 'console.log("fake-token-never-run");\n' },
  };
  const dep = (p: FakePkg): Dep => ({ name: p.name, version: p.version });

  function gitRepo(base: Files): { dir: string; git: (...a: string[]) => string } {
    const dir = newDir('repo');
    const git = (...a: string[]): string => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.name', 'kitty-fixture');
    git('config', 'user.email', 'kitty-fixture@example.invalid');
    write(dir, base);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    return { dir, git };
  }

  async function scenario(): Promise<{ r: FakeRegistry; base: Files; head: Files }> {
    const r = await startFakeRegistry([PLAIN, SCRIPTED]);
    open.push(r);
    const dist = (n: string, v: string) => r.dist(n, v);
    const base = npmProject({ registry: [PLAIN, SCRIPTED], deps: [dep(PLAIN)], dist });
    const head = npmProject({ registry: [PLAIN, SCRIPTED], deps: [dep(PLAIN), dep(SCRIPTED)], dist });
    return { r, base, head };
  }

  it.skipIf(process.platform === 'win32')('runs through its own shebang, as pre-commit starts it', () => {
    const out = execFileSync(join(root, BUNDLE), ['--version'], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '' } });
    expect(out).toBe('0.1.0\n');
  });

  it('prints the version', async () => {
    const res = await runBundle(['--version'], newDir('v'), newDir('cache'));
    expect(res).toMatchObject({ code: 0, out: '0.1.0\n' });
  });

  it('exits 0 on a clean lockfile (the hook arguments, offline, cold cache)', async () => {
    const { base } = await scenario();
    const { dir } = gitRepo(base);
    const res = await runBundle(HOOK_ARGS, dir, newDir('cache'));
    expect(res.err).toBe('');
    expect(res.code).toBe(0);
    expect(res.out).toContain('🐱');
  });

  it('exits 3 (INCOMPLETE) when a scripted package is added and the cache is cold', async () => {
    const { r, base, head } = await scenario();
    const { dir } = gitRepo(base);
    write(dir, head);
    const res = await runBundle(HOOK_ARGS, dir, newDir('cache'));
    expect(res.code).toBe(3);
    expect(res.out + res.err).toMatch(/INCOMPLETE/);
    expect(r.requests).toEqual([]);
  });

  it('exits 1 (NEW_SCRIPTED) when a scripted package is added and the warm-cache hook command warmed it online', async () => {
    const { r, base, head } = await scenario();
    const { dir } = gitRepo(base);
    write(dir, head);
    const cache = newDir('cache');
    const warm = await runBundle(warmHook.entry.split(' ').slice(1), dir, cache);
    expect(warm.code).toBe(0);
    const before = r.requests.length;
    expect(before).toBeGreaterThan(0);
    const res = await runBundle(HOOK_ARGS, dir, cache);
    expect(res.code).toBe(1);
    expect(res.out).toContain('NEW_SCRIPTED @kitty-fixture/scripted@1.0.0');
    expect(res.out + res.err).not.toContain('fake-token-never-run');
    expect(r.requests.length).toBe(before);
  });
});

function write(dir: string, files: Files): void {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
}

function findBun(): string | undefined {
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const dirs = [...(process.env['PATH'] ?? '').split(delimiter), join(process.env['HOME'] ?? '', '.bun', 'bin')];
  // Only the pinned Bun reproduces the committed bytes; any other (or none) skips, and dist-check covers CI.
  for (const d of dirs) {
    const p = join(d, exe);
    if (d === '' || !existsSync(p)) continue;
    const v = spawnSync(p, ['--version'], { encoding: 'utf8' });
    return v.status === 0 && v.stdout.trim() === '1.4.4' ? p : undefined;
  }
  return undefined;
}
