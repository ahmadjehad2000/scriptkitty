import { describe, expect, it } from 'vitest';
import { yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';
import { corpus } from '../helpers/resolved-corpus.js';
import { yarnLockedRemoteType } from '../helpers/yarn-oracle.js';

// Yarn 1.22.22's own code (devDependency) as an oracle. Node only: the oracle does not load under Bun (its
// shebang is not stripped), so runtimes.yml excludes this file and leaves it to ci.yml.
describe('R107 audit: Yarn 1.22.22 fetches a locked registry entry as a tarball unless `resolved` is a git URL', () => {
  it('a registry entry of the Yarn 1 adapter is fetched by TarballFetcher (which checks the integrity)', () => {
    const urls = corpus().filter((u) => !/\s/.test(u) && !u.includes('"'));
    const diffs: string[] = [];
    const tally: Record<string, number> = {};
    for (const u of urls) {
      const lock = `# yarn lockfile v1\n\n"@kitty-fixture/purr@0.4.1":\n  version "0.4.1"\n  resolved "${u}"\n  integrity sha512-AAAA\n`;
      let ours: string;
      try {
        ours = yarnClassicAdapter.parse(lock, 'yarn.lock')[0]!.source;
      } catch {
        ours = 'refused';
      }
      const theirs = yarnLockedRemoteType(u);
      tally[`${theirs} -> ${ours}`] = (tally[`${theirs} -> ${ours}`] ?? 0) + 1;
      if (ours === 'registry' && theirs !== 'tarball') diffs.push(`${u}: yarn ${theirs}, ours registry`);
      if (theirs === 'git' && ours !== 'git' && ours !== 'refused') diffs.push(`${u}: yarn git, ours ${ours}`);
    }
    expect(diffs).toEqual([]);
    // the git URLs of the corpus (git+https) are refused: a registry range locked to a git URL is no Yarn 1 lockfile
    expect(tally).toMatchObject({ 'tarball -> registry': expect.any(Number), 'git -> refused': expect.any(Number) });
  });
});
