/**
 * Fixture for .github/workflows/action-e2e.yml: the committed bump-adds-postinstall scenario
 * (test/fixtures/npm/bump-adds-postinstall/{base,head}) as a git repository with a base commit and a head commit,
 * its lockfiles pointed at a fake registry served from this process (the committed SRIs depend on the zlib that
 * built the tarballs, so they are rewritten the way pointAtRegistry does for the unit tests).
 *
 * Usage (from the repository root): node build/e2e/test/e2e/action-fixture.js <repo-dir> <ready-file>
 * Writes `registry=<url>` and `base=<sha>` lines (GITHUB_OUTPUT format) to <ready-file> once ready, then keeps
 * serving until the job ends.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeRegistry } from '../fake-registry/server.js';
import { pointAtRegistry } from '../helpers/npm-project.js';
import { SCENARIOS } from '../scenarios.js';

const SCENARIO = 'bump-adds-postinstall';
const [dir, ready] = process.argv.slice(2);
if (dir === undefined || ready === undefined) throw new Error('usage: action-fixture.js <repo-dir> <ready-file>');

const r = await startFakeRegistry(SCENARIOS[SCENARIO].registry);
mkdirSync(dir, { recursive: true });
const git = (...a: string[]): string => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }).trim();
git('init', '-q');
git('config', 'user.name', 'kitty-fixture');
git('config', 'user.email', 'kitty-fixture@example.invalid');

function commit(side: 'base' | 'head'): string {
  const from = join('test', 'fixtures', 'npm', SCENARIO, side);
  for (const name of readdirSync(from)) {
    let text = readFileSync(join(from, name), 'utf8');
    if (name === 'package-lock.json') text = pointAtRegistry(text, r);
    writeFileSync(join(dir!, name), text);
  }
  git('add', '.');
  git('commit', '-q', '-m', side);
  return git('rev-parse', 'HEAD');
}

const base = commit('base');
commit('head');
writeFileSync(`${ready}.tmp`, `registry=${r.url}\nbase=${base}\n`);
renameSync(`${ready}.tmp`, ready);
