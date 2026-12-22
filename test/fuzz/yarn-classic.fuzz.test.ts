import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LockfileError } from '../../src/lockfiles/types.js';
import { parseYarnV1, yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';

const H = '# yarn lockfile v1\n\n';
const attempt = (c: string): void => {
  try {
    yarnClassicAdapter.parse(c, 'yarn.lock');
    parseYarnV1(c);
  } catch (e) {
    expect(e).toBeInstanceOf(LockfileError);
    for (const l of (e as Error).message.split('\n')) expect(l.startsWith('::') || l.startsWith('##[')).toBe(false);
  }
};

const piece = fc.constantFrom(
  '"', '\\', ',', ':', ' ', '  ', '    ', '\t', '\r', '\n', '@', '#', 'version', 'resolved', 'integrity', 'dependencies',
  '@kitty-fixture/x', '@^1', 'npm:', '__proto__', 'constructor', 'https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz', 'file:', 'link:', 'git+ssh://', '1.0.0',
);

describe('yarn classic fuzz', () => {
  it('arbitrary text after the header throws only LockfileError', async () => {
    await fc.assert(fc.property(fc.string({ maxLength: 300 }), (s) => attempt(H + s)), { numRuns: 500 });
  });

  it('arbitrary text with or without a header throws only LockfileError', async () => {
    await fc.assert(fc.property(fc.string({ unit: 'binary', maxLength: 200 }), (s) => attempt(s)), { numRuns: 300 });
  });

  it('token soup in lockfile shape throws only LockfileError', async () => {
    await fc.assert(fc.property(fc.array(piece, { maxLength: 60 }), (ps) => attempt(H + ps.join(''))), { numRuns: 800 });
  });

  it('mutated valid entries throw only LockfileError', async () => {
    const valid = `${H}"@kitty-fixture/x@^1", "@kitty-fixture/x@~1.2":\n  version "1.0.0"\n  resolved "https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz#0123456789abcdef0123456789abcdef01234567"\n  integrity sha512-AAAA\n  dependencies:\n    "@kitty-fixture/y" "^1"\n`;
    await fc.assert(
      fc.property(fc.nat(valid.length), fc.nat(5), fc.string({ maxLength: 4 }), (at, del, ins) => attempt(valid.slice(0, at) + ins + valid.slice(at + del))),
      { numRuns: 800 },
    );
  });

  it('hostile input is linear: many lines, long lines, many specifiers', () => {
    const cases: string[] = [
      H + '  a\n'.repeat(100_000),
      H + 'x\n'.repeat(100_000),
      H + '"a@^1":\n' + '  k "v"\n'.repeat(1) + '    d "1"\n'.repeat(100_000),
      H + '"' + 'a'.repeat(2_000_000),
      H + '"' + '\\'.repeat(2_000_000),
      H + '"@kitty-fixture/x@^1":\n  version "' + '1'.repeat(2_000_000) + '"\n  resolved "https://r.example/' + '/'.repeat(1_000_000) + '"\n',
      H + Array.from({ length: 50_000 }, (_, i) => `"@kitty-fixture/n${i}@^1":\n  version "1.0.0"\n  resolved "file:../x"\n`).join('\n'),
      H + Array.from({ length: 100_000 }, (_, i) => `"@kitty-fixture/x@${i}"`).join(', ') + ':\n  version "1.0.0"\n  resolved "file:../x"\n',
      H + ' '.repeat(2_000_000) + 'a\n',
      H + ':'.repeat(2_000_000) + '\n',
    ];
    // R110: per-case ceilings, 10x the slower of the Node/Bun local max with a 1000 ms floor (cases 0-2, 8 take 0-18 ms).
    // Local max ms (Node/Bun): 0-2: 1/1, 3: 22/7, 4: 15/8, 5: 46/32, 6: 172/179, 7: 429/516, 8: 18/18, 9: 295/126.
    // A quadratic scan of any case's 5e5-3e6 chars is >=2.5e11 steps, 100 s+.
    const CEILINGS_MS = [1000, 1000, 1000, 1000, 1000, 1000, 2000, 6000, 1000, 3000];
    cases.forEach((c, i) => {
      const t = performance.now();
      attempt(c);
      expect(performance.now() - t, `case ${i}`).toBeLessThan(CEILINGS_MS[i]!);
    });
  }, 120_000);
});
