/**
 * Generates the committed npm scenario fixtures (test/fixtures/npm/<scenario>/{base,head}/) from
 * test/scenarios.ts, with tarball URLs under FIXTURE_REGISTRY and the SRI / pin digests the fake
 * registry produces. test/unit/scenario-fixtures.test.ts checks they are current.
 *
 * Regenerate: SCRIPTKITTY_REGEN=1 npx vitest run test/unit/scenario-fixtures.test.ts
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfig } from '../../src/registry/config.js';
import { startFakeRegistry } from '../fake-registry/server.js';
import { FIXTURE_REGISTRY, npmProject, pinFileFor, type Files } from '../helpers/npm-project.js';
import { SCENARIOS, type ScenarioName } from '../scenarios.js';

export const NPM_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'npm');
export const SIDES = ['base', 'head'] as const;
export type Side = (typeof SIDES)[number];

export async function buildScenarioFixtures(name: ScenarioName): Promise<Record<Side, Files>> {
  const s = SCENARIOS[name];
  const r = await startFakeRegistry(s.registry);
  try {
    const client = createRegistryClient(loadRegistryConfig({ files: { npmrc: [`registry=${r.url}`] }, env: {} }), {
      retries: 0,
    });
    const common = { registry: s.registry, ...(s.workspaces ? { workspaces: s.workspaces } : {}) };
    let pinFile: string | undefined;
    if (s.pins !== undefined) {
      const live = npmProject({ ...common, deps: s.base, dist: (n, v) => r.dist(n, v) });
      pinFile = await pinFileFor(live, s.pins, client);
    }
    const dist = (n: string, v: string): { tarball: string; integrity: string } => {
      const d = r.dist(n, v);
      return { tarball: FIXTURE_REGISTRY + d.tarball.slice(r.url.length), integrity: d.integrity };
    };
    const side = (deps: typeof s.base, allowScripts: string[] | undefined): Files =>
      npmProject({
        ...common,
        deps,
        dist,
        ...(pinFile !== undefined ? { pinFile } : {}),
        ...(allowScripts !== undefined ? { allowScripts } : {}),
      });
    return { base: side(s.base, s.allowScripts?.base), head: side(s.head, s.allowScripts?.head) };
  } finally {
    await r.close();
  }
}

async function walk(dir: string, root: string, out: Files): Promise<void> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, root, out);
    else out[relative(root, p).split('\\').join('/')] = await readFile(p, 'utf8');
  }
}

/** The committed fixture files of one side, keyed by posix relative path. */
export async function readScenarioFixtures(name: ScenarioName, side: Side): Promise<Files> {
  const out: Files = {};
  const root = join(NPM_FIXTURES, name, side);
  await walk(root, root, out);
  return out;
}

export async function writeScenarioFixtures(): Promise<void> {
  for (const name of Object.keys(SCENARIOS) as ScenarioName[]) {
    const built = await buildScenarioFixtures(name);
    for (const side of SIDES) {
      const root = join(NPM_FIXTURES, name, side);
      await rm(root, { recursive: true, force: true });
      for (const [rel, text] of Object.entries(built[side])) {
        await mkdir(dirname(join(root, rel)), { recursive: true });
        await writeFile(join(root, rel), text);
      }
    }
  }
}
