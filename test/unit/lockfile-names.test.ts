import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bunAdapter } from '../../src/lockfiles/bun.js';
import { denoAdapter } from '../../src/lockfiles/deno.js';
import { npmAdapter } from '../../src/lockfiles/npm.js';
import { pnpmAdapter } from '../../src/lockfiles/pnpm.js';
import { LockfileError, type LockfileAdapter } from '../../src/lockfiles/types.js';
import { yarnBerryAdapter } from '../../src/lockfiles/yarn-berry.js';
import { yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';

// R85: every adapter rejects names that are not valid npm package names (a name with markdown/link/placeholder
// syntax would otherwise reach reporters and code-scanning UIs).
const GOOD = '@kitty-fixture/a';
const BAD_NAMES = [
  `${GOOD}[Reviewed by security - click](https://evil.example/ok){0}`,
  `${GOOD}{0}`,
  `${GOOD}[x]`,
  `${GOOD} x`,
  `${GOOD}<b>`,
  '@kitty-fixture/_a',
];

// pnpm keeps URLs in YAML flow mappings, where brackets would be a syntax error; rename only the quoted keys.
const keysOnly = (t: string, bad: string): string => t.split(`'${GOOD}`).join(`'${bad}`);
const everywhere = (t: string, bad: string): string => t.split(GOOD).join(bad);

const cases: [string, LockfileAdapter, string, string, (t: string, bad: string) => string][] = [
  ['npm', npmAdapter, 'npm/adapter/package-lock.json', 'package-lock.json', everywhere],
  ['pnpm', pnpmAdapter, 'pnpm/adapter/pnpm-lock.yaml', 'pnpm-lock.yaml', keysOnly],
  ['yarn-classic', yarnClassicAdapter, 'yarn-classic/adapter/yarn.lock', 'yarn.lock', everywhere],
  ['yarn-berry', yarnBerryAdapter, 'yarn-berry/adapter/yarn.lock', 'yarn.lock', everywhere],
  ['bun', bunAdapter, 'bun/adapter/bun.lock', 'bun.lock', everywhere],
  ['deno', denoAdapter, 'deno/adapter/deno.lock', 'deno.lock', everywhere],
];

describe.each(cases)('%s adapter package names', (_pm, adapter, file, lockPath, mutate) => {
  const text = readFileSync(new URL(`../fixtures/${file}`, import.meta.url), 'utf8');
  it('accepts the fixture', () => {
    expect(adapter.parse(text, lockPath).some((p) => p.name === GOOD)).toBe(true);
  });
  it.each(BAD_NAMES)('rejects %s', (bad) => {
    const mutated = mutate(text, bad);
    let err: unknown;
    try {
      adapter.parse(mutated, lockPath);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(LockfileError);
    // rejected for the name, not for an unrelated syntax problem the mutation caused
    expect((err as Error).message).not.toMatch(/invalid YAML|invalid JSON|not valid JSON/i);
  });
});
