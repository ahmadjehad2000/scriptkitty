/**
 * The demo (demo/demo.tape, demo/serve.mjs, demo/setup.mjs, demo/fixture) stays true: its fixture is internally
 * consistent, it never installs anything, and running its story through the real CLI gives the result the GIF
 * shows (a clean check on main, CHANGED_APPROVED for @kitty-fixture/fluffy after the bump).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main, type Io } from '../../src/cli.js';
import { readTarGz } from '../../src/registry/tar.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const demo = join(root, 'demo');
const read = (...p: string[]): string => readFileSync(join(demo, ...p), 'utf8');
const FIXTURE_REGISTRY = 'http://127.0.0.1:14873/';

interface DemoRegistry {
  url: string;
  close(): Promise<void>;
}
// .mjs modules without type declarations: imported by URL so the type checker does not resolve them
const serveMod = (await import(pathToFileURL(join(demo, 'serve.mjs')).href)) as {
  DEMO_PORT: number;
  startDemoRegistry(o?: { port?: number }): Promise<DemoRegistry>;
};
const setupMod = (await import(pathToFileURL(join(demo, 'setup.mjs')).href)) as {
  setupDemoRepo(dir: string, registry?: string): void;
};

interface LockEntry {
  version?: string;
  resolved?: string;
  integrity?: string;
  hasInstallScript?: boolean;
}
const lockOf = (layer: string): Record<string, LockEntry> =>
  (JSON.parse(read('fixture', 'project', layer, 'package-lock.json')) as { packages: Record<string, LockEntry> }).packages;

/** The committed tarball a lockfile `resolved` URL names. */
function tarballFor(resolved: string): Buffer {
  expect(resolved.startsWith(FIXTURE_REGISTRY)).toBe(true);
  const [scope, base, dash, file] = resolved.slice(FIXTURE_REGISTRY.length).split('/');
  expect(dash).toBe('-');
  return readFileSync(join(demo, 'fixture', 'registry', scope!, base!, file!));
}

describe('demo fixture', () => {
  it('names the fake registry port that serve.mjs listens on, and never runs install scripts', () => {
    expect(serveMod.DEMO_PORT).toBe(14873);
    expect(read('fixture', 'project', 'main', '.npmrc')).toBe(`registry=${FIXTURE_REGISTRY}\nignore-scripts=true\n`);
  });

  it('every lockfile entry matches its committed tarball, and the bump only moves fluffy to 1.0.1 with a postinstall', () => {
    for (const layer of ['main', 'bump']) {
      for (const [key, e] of Object.entries(lockOf(layer))) {
        if (key === '') continue;
        expect(key).toMatch(/^node_modules\/@kitty-fixture\/[a-z]+$/);
        const tgz = tarballFor(e.resolved!);
        expect(e.integrity).toBe(`sha512-${createHash('sha512').update(tgz).digest('base64')}`);
        const files = readTarGz(new Uint8Array(tgz), new Set(['package.json']));
        const pj = JSON.parse(new TextDecoder().decode(files.get('package.json'))) as { name: string; version: string; scripts?: Record<string, string> };
        expect(`node_modules/${pj.name}`).toBe(key);
        expect(pj.version).toBe(e.version);
        expect(e.hasInstallScript === true).toBe(pj.scripts?.postinstall !== undefined);
      }
    }
    const main = lockOf('main');
    const bump = lockOf('bump');
    expect(Object.keys(bump)).toEqual(Object.keys(main));
    const changed = Object.keys(main).filter((k) => JSON.stringify(main[k]) !== JSON.stringify(bump[k]));
    expect(changed.sort()).toEqual(['', 'node_modules/@kitty-fixture/fluffy']);
    expect(main['node_modules/@kitty-fixture/fluffy']?.version).toBe('1.0.0');
    expect(bump['node_modules/@kitty-fixture/fluffy']).toMatchObject({ version: '1.0.1', hasInstallScript: true });
    const files = readTarGz(new Uint8Array(tarballFor(bump['node_modules/@kitty-fixture/fluffy']!.resolved!)), new Set(['package.json']));
    expect(JSON.parse(new TextDecoder().decode(files.get('package.json'))).scripts).toEqual({ postinstall: 'node setup.js' });
  });

  it('approves fluffy by name only, and holds only synthetic package names', () => {
    const pj = JSON.parse(read('fixture', 'project', 'main', 'package.json')) as { name: string; allowScripts: Record<string, boolean> };
    expect(pj.name).toBe('kitty-fixture-demo');
    expect(pj.allowScripts['@kitty-fixture/fluffy']).toBe(true);
    for (const dir of readdirSync(join(demo, 'fixture', 'registry'))) expect(dir).toBe('@kitty-fixture');
  });

  it('the tape runs the story it is about', () => {
    const tape = read('demo.tape');
    expect(tape).toContain('Output demo/scriptkitty.gif');
    expect(tape).toContain('node demo/serve.mjs');
    expect(tape).toContain('node demo/setup.mjs');
    expect(tape).toContain('Type "scriptkitty check"');
    expect(tape).toContain('Type "git checkout -q bump');
    expect(tape).toContain('Type "scriptkitty check --base main"');
  });
});

describe('demo story through the real CLI', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'scriptkitty-demo-'));
  const repo = join(tmp, 'app');
  let registry: DemoRegistry;
  beforeAll(async () => {
    vi.stubEnv('HOME', tmp);
    registry = await serveMod.startDemoRegistry({ port: 0 });
    setupMod.setupDemoRepo(repo, registry.url);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await registry.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  let n = 0;
  async function run(argv: string[]): Promise<{ code: number; out: string }> {
    const out: string[] = [];
    const io: Io = { stdout: (s) => out.push(s), stderr: (s) => out.push(s), cwd: repo, env: { HOME: tmp, XDG_CACHE_HOME: join(tmp, `cache-${n++}`) } };
    return { code: await main(argv, io), out: out.join('') };
  }

  it('main is clean, and the bump is CHANGED_APPROVED for the version that gained the script', async () => {
    const clean = await run(['check']);
    expect(clean.out).toBe('🐱 3 deps · 1 run install scripts · 0 changed since approval · 0 new · 0 unverifiable\n');
    expect(clean.code).toBe(0);

    execFileSync('git', ['checkout', '-q', 'bump'], { cwd: repo });
    const bumped = await run(['check', '--base', 'main']);
    expect(bumped.out).toContain('1 changed since approval (@kitty-fixture/fluffy 1.0.0→1.0.1)');
    expect(bumped.out).toContain(
      'HIGH CHANGED_APPROVED @kitty-fixture/fluffy@1.0.1 (from 1.0.0) — approved via package.json#allowScripts; base had no install scripts',
    );
    expect(bumped.code).toBe(0);
    expect((await run(['check', '--base', 'main', '--fail-on'])).code).toBe(1);

    const explained = await run(['explain', '@kitty-fixture/fluffy']);
    expect(explained.out).toContain('postinstall: node setup.js');
    expect(explained.out).toMatch(/setup\.js sha256 [0-9a-f]{64}/);
  });
});
