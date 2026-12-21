import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bunAdapter } from '../../src/lockfiles/bun.js';
import { denoAdapter } from '../../src/lockfiles/deno.js';
import { npmAdapter } from '../../src/lockfiles/npm.js';
import { pnpmAdapter } from '../../src/lockfiles/pnpm.js';
import { isValidPackageName } from '../../src/lockfiles/names.js';
import { LockfileError, type LockfileAdapter } from '../../src/lockfiles/types.js';
import { yarnBerryAdapter } from '../../src/lockfiles/yarn-berry.js';
import { yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';

// R85/R85a: every adapter applies npm's validForOldPackages rule to registry names: names that really exist on
// the registry (leading `_` or `-`, uppercase, `!` `'`) load, names with markup, spaces or control characters do not.
const GOOD = '@kitty-fixture/a';
const BAD_NAMES = [
  `${GOOD}[Reviewed by security - click](https://evil.example/ok){0}`,
  `${GOOD}{0}`,
  `${GOOD}[x]`,
  `${GOOD}\\ud800`,
  `${GOOD} x`,
  `${GOOD}<b>`,
  '_kitty-fixture-a',
  '.kitty-fixture-a',
  '@kitty-fixture/',
  '@/a',
  'node_modules',
  'favicon.ico',
];

const OK_NAMES = ['@kitty-fixture/_a', '@kitty-fixture/-a', '@kitty-fixture/A', '@kitty-fixture/a!', "@kitty-fixture/it's", '@_kitty-fixture/a', '@-kitty-fixture/a', '-kitty-fixture-a', '-', 'Kitty-Fixture-A'];

// pnpm keeps URLs in YAML flow mappings, where brackets would be a syntax error; rename only the quoted keys.
const keysOnly = (t: string, bad: string): string => t.split(`'${GOOD}`).join(`'${bad.replace(/'/g, "''")}`);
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

describe.each(cases)('%s adapter accepts real registry names', (_pm, adapter, file, lockPath, mutate) => {
  const text = readFileSync(new URL(`../fixtures/${file}`, import.meta.url), 'utf8');
  it.each(OK_NAMES)('accepts %s', (ok) => {
    const pkgs = adapter.parse(mutate(text, ok), lockPath);
    expect(pkgs.some((p) => p.name === ok)).toBe(true);
  });
});

describe('isValidPackageName (npm validForOldPackages)', () => {
  it.each(['@kitty-fixture/a', '@kitty-fixture/_a', '-', 'A', "it's", 'a!', '@-kitty-fixture/_a'])('accepts %s', (n) => {
    expect(isValidPackageName(n)).toBe(true);
  });
  it.each(['', 'a'.repeat(215), 'a\ud800', '\udc00a', ' a', 'a ', '.a', '_a', 'a b', 'a[b]', 'a{0}', 'a<b>', 'a\u0007', 'a\n', 'a\u202e', 'a/b', '@s/', '@/a', '@s/a/b', 'node_modules', 'favicon.ico', 'a@b'])(
    'rejects %j',
    (n) => {
      expect(isValidPackageName(n)).toBe(false);
    },
  );
  it('rejects non-strings', () => {
    expect(isValidPackageName(undefined)).toBe(false);
    expect(isValidPackageName(3)).toBe(false);
  });
});

describe('npm adapter folder entries (M6)', () => {
  it('does not validate workspace/link folder basenames that have no name field', () => {
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'root' },
        'packages/_internal': { version: '1.0.0' },
        '../shared lib': { version: '1.0.0', link: true },
      },
    });
    expect(npmAdapter.parse(lock, 'package-lock.json').map((p) => p.name)).toEqual(expect.arrayContaining(['_internal', 'shared lib']));
  });
});

describe('npm adapter folder keys with remote sources (I2)', () => {
  const lock = (key: string, extra: object) =>
    JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { name: 'root' }, [key]: { version: '1.0.0', hasInstallScript: true, ...extra } },
    });
  const reg = { resolved: 'https://registry.npmjs.org/x/-/x-1.0.0.tgz', integrity: `sha512-${'A'.repeat(86)}==` };
  it('rejects a hostile folder key whose entry resolves remotely', () => {
    const key = 'vendor/x[Reviewed - click](https://evil.example){0} \u202e';
    expect(() => npmAdapter.parse(lock(key, reg), 'package-lock.json')).toThrow(LockfileError);
    expect(() => npmAdapter.parse(lock(key, { resolved: 'git+https://example.invalid/x.git#' + 'a'.repeat(40) }), 'package-lock.json')).toThrow(LockfileError);
  });
  it('still loads workspace and link folders', () => {
    expect(npmAdapter.parse(lock('packages/_internal', {}), 'package-lock.json')[0]!.source).toBe('workspace');
    expect(npmAdapter.parse(lock('../shared lib', { link: true }), 'package-lock.json')[0]!.source).toBe('link');
  });
});
