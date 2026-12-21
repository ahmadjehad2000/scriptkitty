#!/usr/bin/env node
// Builds the demo's throwaway git repository from demo/fixture/project:
//
//   node demo/setup.mjs <dir> [--registry <url>]
//
// <dir> must not exist. Branch `main` holds fixture/project/main (approvals by name in package.json#allowScripts,
// scriptkitty pins in scriptkitty.lock.json). Branch `bump` adds fixture/project/bump on top: the Dependabot-style
// bump of @kitty-fixture/fluffy 1.0.0 -> 1.0.1, whose new version gains `postinstall: node setup.js`. `main` stays
// checked out. --registry replaces the fake registry address the fixture names (http://127.0.0.1:14873/), for a
// demo registry on another port. Spawns only git; never installs anything.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_REGISTRY = 'http://127.0.0.1:14873/';
const PROJECT = join(dirname(fileURLToPath(import.meta.url)), 'fixture', 'project');

/** Copy one fixture layer into `dir`, pointing it at `registry`. */
function overlay(layer, dir, registry) {
  for (const f of readdirSync(join(PROJECT, layer))) {
    const text = readFileSync(join(PROJECT, layer, f), 'utf8');
    writeFileSync(join(dir, f), text.split(FIXTURE_REGISTRY).join(registry));
  }
}

export function setupDemoRepo(dir, registry = FIXTURE_REGISTRY) {
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  mkdirSync(dir, { recursive: true });
  overlay('main', dir, registry);
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=kitty-fixture', '-c', 'user.email=demo@kitty-fixture.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'demo project');
  git('checkout', '-q', '-b', 'bump');
  overlay('bump', dir, registry);
  git('commit', '-q', '-am', 'bump @kitty-fixture/fluffy from 1.0.0 to 1.0.1');
  git('checkout', '-q', 'main');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir] = process.argv.slice(2);
  if (dir === undefined || dir.startsWith('--')) {
    process.stderr.write('usage: node demo/setup.mjs <dir> [--registry <url>]\n');
    process.exit(2);
  }
  const i = process.argv.indexOf('--registry');
  setupDemoRepo(resolve(dir), i > 0 ? process.argv[i + 1] : undefined);
}
