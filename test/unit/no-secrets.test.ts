/**
 * Repository hygiene: no credential-shaped strings in the sources, tests, docs or CI files, and every package name in
 * the test fixtures under @kitty-fixture/ (Global Constraints: synthetic fixtures only, fake tokens `fake-token-*`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// npm automation/publish tokens, GitHub classic PATs, GitLab PATs, PEM private keys. The PEM pattern allows only
// capitals and spaces before PRIVATE, so this file (and the plan quoting the brief's `.*`) do not match themselves.
const SECRET_PATTERNS: readonly RegExp[] = [
  /npm_[A-Za-z0-9]{36}/,
  /ghp_[A-Za-z0-9]{36}/,
  /glpat-[A-Za-z0-9_-]{20}/,
  /-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}/,
];

/** The secret-shaped substrings of a text, one per pattern hit. */
function secretsIn(text: string): string[] {
  const hits: string[] = [];
  for (const re of SECRET_PATTERNS) {
    const m = new RegExp(re.source, 'g');
    for (const x of text.matchAll(m)) hits.push(x[0]);
  }
  return hits;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.superpowers']);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(p, out);
    } else if (e.isFile()) {
      out.push(p);
    }
  }
  return out;
}

// test/, src/, docs/ as the plan says, plus everything else we ship or run in CI (bundles, workflows, templates).
const SCANNED = ['test', 'src', 'docs', '.github', 'ci', 'action', 'hook', 'bin', 'schema', 'demo'];
const rootFiles = readdirSync(root, { withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => join(root, e.name));
const files = [...SCANNED.flatMap((d) => walk(join(root, d))), ...rootFiles];

describe('no secrets in the repository', () => {
  it('the patterns catch real-shaped tokens and keys, and not our fake tokens', () => {
    // built at run time, so no real-shaped string is written in this file
    const samples = [
      `npm_${'a1B2'.repeat(9)}`,
      `ghp_${'Z9y8'.repeat(9)}`,
      `glpat-${'x_Y-'.repeat(5)}`,
      `${'-'.repeat(5)}BEGIN RSA PRIVATE KEY${'-'.repeat(5)}`,
      `${'-'.repeat(5)}BEGIN PRIVATE KEY${'-'.repeat(5)}`,
      `${'-'.repeat(5)}BEGIN OPENSSH PRIVATE KEY${'-'.repeat(5)}`,
    ];
    for (const s of samples) expect(secretsIn(`token = ${s}\n`), s).toEqual([s]);
    for (const fake of ['fake-token-abc', 'fake-token-npm_1234', '//127.0.0.1/:_authToken=fake-token-registry', 'npm_config_registry']) {
      expect(secretsIn(fake), fake).toEqual([]);
    }
  });

  it('scans a real tree that uses fake tokens', () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files.some((f) => readFileSync(f, 'latin1').includes('fake-token-'))).toBe(true);
  });

  it('no file holds a secret-shaped string', () => {
    const found: string[] = [];
    for (const f of files) for (const hit of secretsIn(readFileSync(f, 'latin1'))) found.push(`${relative(root, f)}: ${hit.slice(0, 12)}…`);
    expect(found).toEqual([]);
  });
});

describe('fixture package names', () => {
  // Fixture data: the test/fixtures trees, the conformance goldens and the demo project. A root project may be named
  // kitty-fixture-*.
  const fixtureFiles = [
    ...walk(join(root, 'test', 'fixtures')),
    ...walk(join(root, 'test', 'conformance', 'golden')),
    ...walk(join(root, 'demo', 'fixture')),
  ];
  const NAME = /"name"\s*:\s*"([^"]*)"/g;

  it('finds names to check', () => {
    const all = fixtureFiles.flatMap((f) => [...readFileSync(f, 'latin1').matchAll(NAME)]);
    expect(all.length).toBeGreaterThan(50);
  });

  it('every "name" is @kitty-fixture/* (or a kitty-fixture-* root)', () => {
    const bad: string[] = [];
    for (const f of fixtureFiles) {
      for (const m of readFileSync(f, 'latin1').matchAll(NAME)) {
        const name = m[1]!;
        if (!name.startsWith('@kitty-fixture/') && !/^kitty-fixture-[a-z0-9-]+$/.test(name)) bad.push(`${relative(root, f)}: ${name}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
