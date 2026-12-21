import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LockfileError } from '../../src/lockfiles/types.js';
import { parseYarnV1Blocks, yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';
import { yarnRead } from '../helpers/yarn-oracle.js';

// R49 differential oracle: Yarn 1.22.22's own parser. Whenever scriptkitty accepts a lockfile, yarn must read
// it natively (no YAML fallback) and see exactly the same specifiers, fields, versions and integrity.

const H = '# yarn lockfile v1\n\n';
const plain = (v: unknown): unknown => {
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, plain(x)]));
};

function check(text: string): boolean {
  let blocks;
  let pkgs;
  try {
    blocks = parseYarnV1Blocks(text, 'yarn.lock');
    pkgs = yarnClassicAdapter.parse(text, 'yarn.lock');
  } catch (e) {
    expect(e).toBeInstanceOf(LockfileError);
    return false;
  }
  const y = yarnRead(text);
  expect(y.fellBack).toBe(false);
  const mine = blocks.flatMap((b) => b.specifiers);
  expect(Object.keys(y.object).sort()).toEqual([...mine].sort());
  for (const b of blocks) for (const s of b.specifiers) expect(plain(y.object[s])).toEqual(plain(b.fields));
  expect(pkgs).toHaveLength(blocks.length);
  pkgs.forEach((p, i) => {
    // R50: local sources only when every specifier is that protocol, case-sensitively
    if (p.source === 'link' || p.source === 'file') {
      for (const sp of blocks[i]!.specifiers) expect(sp.slice(sp.indexOf('@', 1) + 1).startsWith(`${p.source}:`)).toBe(true);
    }
    const f = blocks[i]!.fields;
    expect(p.version).toBe(f['version']);
    if (f['integrity'] !== undefined) expect(p.integrity).toBe(f['integrity']);
    else expect(p.integrity).toBeUndefined();
    if (typeof f['resolved'] === 'string') expect(f['resolved'].startsWith(p.resolved!)).toBe(true);
  });
  return true;
}

const tok = fc.constantFrom(
  '"', '\\', '\\\\', ',', ':', ': ', ' ', '  ', '    ', '      ', '\t', '\r', '\r\n', '\n', '\n\n', '@', '#', '# c', "'", '?', '- ',
  'version', 'resolved', 'integrity', 'uid', 'name', 'dependencies', 'optionalDependencies',
  '@kitty-fixture/x', '@kitty-fixture/x@^1', '@kitty-fixture/y@~2', 'npm:', '__proto__', 'constructor', 'true', 'false', 'trueish', '1', '1.0.0', '0.0.0',
  'https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz', 'file:../x', 'link:../x', 'FILE:../x', 'Link:../x', '@kitty-fixture/x@file:../x', '@kitty-fixture/x@link:../x', 'https://codeload.github.com/o/r/tar.gz/0123456789abcdef0123456789abcdef01234567', 'git+ssh://h/r.git', 'sha512-AAAA==', 'sha512-A sha1-B', '<<<<<<<', '=======', '>>>>>>>', '|||||||',
);
const q = (s: string): string => JSON.stringify(s);
const validLine = fc.constantFrom(
  '"@kitty-fixture/x@^1", "@kitty-fixture/x@~1.2":\n',
  '"@kitty-fixture/y@^2":\n',
  '@kitty-fixture/z@^3:\n',
  'plain@^1:\n',
  `  version ${q('1.0.0')}\n`,
  `  resolved ${q('https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz#0123456789abcdef0123456789abcdef01234567')}\n`,
  '  integrity sha512-AAAA==\n',
  '  uid ""\n',
  '  dependencies:\n',
  '  optionalDependencies:\n',
  `    ${q('@kitty-fixture/y')} ${q('^2')}\n`,
  '    plain "1.x"\n',
  '\n',
  '# comment\n',
);
const line = fc.oneof(
  { weight: 6, arbitrary: validLine },
  { weight: 3, arbitrary: fc.array(tok, { minLength: 1, maxLength: 8 }).map((t) => t.join('') + '\n') },
  { weight: 1, arbitrary: fc.string({ maxLength: 20 }).map((s) => s + '\n') },
);
const doc = fc.array(line, { maxLength: 14 }).map((ls) => H + ls.join(''));

describe('yarn classic differential fuzz (R49 oracle: yarn 1.22.22)', () => {
  it('generated documents: accepted means yarn reads the same, natively', () => {
    let accepted = 0;
    fc.assert(
      fc.property(doc, (t) => {
        if (check(t)) accepted++;
      }),
      { numRuns: 4000 },
    );
    expect(accepted).toBeGreaterThan(50);
  });

  it('single-character mutations of a valid file', () => {
    const valid = `${H}"@kitty-fixture/x@^1", "@kitty-fixture/x@~1.2":\n  version "1.0.0"\n  resolved "https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz#0123456789abcdef0123456789abcdef01234567"\n  integrity sha512-AAAA==\n  dependencies:\n    "@kitty-fixture/y" "^1"\n\n"@kitty-fixture/y@file:../y":\n  version "1.0.0"\n  resolved "file:../y"\n`;
    expect(check(valid)).toBe(true);
    fc.assert(
      fc.property(fc.nat(valid.length), fc.nat(3), fc.string({ maxLength: 3 }), tok, (at, del, ins, t) => {
        check(valid.slice(0, at) + ins + valid.slice(at + del));
        check(valid.slice(0, at) + t + valid.slice(at + del));
      }),
      { numRuns: 4000 },
    );
  });
});
