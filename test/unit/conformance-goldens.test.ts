import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { PM_COMMANDS, ROOT } from '../conformance/pm-commands.js';
import { GOLDEN_DIR, goldenPath, project, readGolden } from '../conformance/run.js';
import { SCENARIOS, type ScenarioName } from '../scenarios.js';

// The real package-manager run (npm run conformance -- <pm>) needs the package managers; this checks, without
// them, that its goldens can never drift from the intent written in test/scenarios.ts and that CI runs every
// package manager the harness knows, installed at the version the harness asserts.
const NAMES = Object.keys(SCENARIOS) as ScenarioName[];
const KEYS = Object.keys(PM_COMMANDS);
const PMS = [...new Set(Object.values(PM_COMMANDS).map((c) => c.pm))];

describe('conformance goldens', () => {
  it.each(KEYS)('%s: every scenario has a golden, a stated skip reason or a recorded divergence', (key) => {
    const c = PM_COMMANDS[key]!;
    for (const name of NAMES) {
      const reason = c.skip?.[name] ?? c.divergent?.[name];
      expect(c.skip?.[name] !== undefined && c.divergent?.[name] !== undefined, `${key} ${name}: both skipped and divergent`).toBe(false);
      if (reason !== undefined) expect(reason.trim(), `${key} ${name}`).not.toBe('');
      else expect(existsSync(goldenPath(c.pm, name)), `${key} ${name}: golden missing`).toBe(true);
    }
    for (const name of [...Object.keys(c.skip ?? {}), ...Object.keys(c.divergent ?? {})]) expect(NAMES, `${key}: unknown scenario`).toContain(name);
  });

  it.each(PMS)('%s: goldens equal the scenario expectations', (pm) => {
    const files = readdirSync(join(GOLDEN_DIR, pm));
    for (const f of files) {
      const name = f.replace(/\.json$/, '') as ScenarioName;
      expect(NAMES, `${pm}/${f} names no scenario`).toContain(name);
      expect(readGolden(pm, name), `${pm}/${f}`).toEqual(project(SCENARIOS[name].expected));
      // a golden nobody runs is stale
      const runners = KEYS.filter((k) => PM_COMMANDS[k]!.pm === pm && PM_COMMANDS[k]!.skip?.[name] === undefined && PM_COMMANDS[k]!.divergent?.[name] === undefined);
      expect(runners.length, `${pm}/${f}: no ${pm} version is expected to produce it`).toBeGreaterThan(0);
    }
  });

  it('has no golden directory for an unknown package manager', () => {
    for (const d of readdirSync(GOLDEN_DIR)) expect(PMS).toContain(d);
  });
});

describe('conformance workflow', () => {
  const wf = parse(readFileSync(join(ROOT, '.github', 'workflows', 'conformance.yml'), 'utf8')) as {
    permissions: unknown;
    on: Record<string, unknown>;
    jobs: Record<string, { permissions?: unknown; strategy: { matrix: { include: { pm: string; setup?: string }[] } } }>;
  };
  const job = wf.jobs['conformance']!;
  const include = job.strategy.matrix.include;

  it('runs every package manager the harness knows, installed at the asserted version', () => {
    expect(include.map((e) => e.pm).sort()).toEqual([...KEYS].sort());
    for (const e of include) expect(e.setup ?? '', e.pm).toBe(PM_COMMANDS[e.pm]!.setup.join(' && '));
  });

  it('pins the Bun and Deno releases it downloads to the versions the harness asserts', () => {
    const text = readFileSync(join(ROOT, '.github', 'workflows', 'conformance.yml'), 'utf8');
    expect(text).toContain(`bun-v${PM_COMMANDS['bun@1']!.version}/bun-linux-x64.zip`);
    expect(text).toContain(`v${PM_COMMANDS['deno@2']!.version}/deno-x86_64-unknown-linux-gnu.zip`);
  });

  it('is read-only and runs weekly', () => {
    expect(wf.permissions).toEqual({ contents: 'read' });
    expect(job.permissions).toEqual({ contents: 'read' });
    expect(wf.on).toHaveProperty('schedule');
  });
});
