import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LockfileError } from '../../src/lockfiles/types.js';
import { parseYarnV1Blocks, yarnClassicAdapter, yarnRangeKind } from '../../src/lockfiles/yarn-classic.js';
import { yarnConsultsDisk, yarnRead, yarnRoute } from '../helpers/yarn-oracle.js';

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
    // R50: local sources only when yarn itself routes every specifier to that local resolver
    if (p.source === 'link' || p.source === 'file') {
      for (const sp of blocks[i]!.specifiers) expect(localRoute(sp.slice(sp.indexOf('@', 1) + 1))).toBe(p.source);
    }
    const f = blocks[i]!.fields;
    expect(p.version).toBe(f['version']);
    if (f['integrity'] !== undefined) expect(p.integrity).toBe(f['integrity']);
    else expect(p.integrity).toBeUndefined();
    if (typeof f['resolved'] === 'string') expect(f['resolved'].startsWith(p.resolved!)).toBe(true);
  });
  return true;
}

/** win32 forms yarn on Windows reads as a path (absolute, or `.\\` / `..\\` relative); POSIX yarn does not. */
const win32Local = (r: string): boolean => /^(?:\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(r);

/** 'file' / 'link' when yarn reads the range from disk, else undefined. */
function localRoute(range: string): 'file' | 'link' | undefined {
  let y: string | null;
  try {
    y = yarnRoute(range);
  } catch {
    return undefined;
  }
  if (y === 'LinkResolver') return 'link';
  // a `file:` tarball goes to yarn's tarball resolver, which reads that local file
  if (y === 'FileResolver' || (y === 'TarballResolver' && range.startsWith('file:')) || (y === null && win32Local(range))) return 'file';
  return undefined;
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
  it('generated documents: accepted means yarn reads the same, natively', async () => {
    let accepted = 0;
    await fc.assert(
      fc.property(doc, (t) => {
        if (check(t)) accepted++;
      }),
      { numRuns: 4000 },
    );
    expect(accepted).toBeGreaterThan(50);
  });

  it('single-character mutations of a valid file', async () => {
    const valid = `${H}"@kitty-fixture/x@^1", "@kitty-fixture/x@~1.2":\n  version "1.0.0"\n  resolved "https://r.example/@kitty-fixture/x/-/x-1.0.0.tgz#0123456789abcdef0123456789abcdef01234567"\n  integrity sha512-AAAA==\n  dependencies:\n    "@kitty-fixture/y" "^1"\n\n"@kitty-fixture/y@file:../y":\n  version "1.0.0"\n  resolved "file:../y"\n`;
    expect(check(valid)).toBe(true);
    await fc.assert(
      fc.property(fc.nat(valid.length), fc.nat(3), fc.string({ maxLength: 3 }), tok, (at, del, ins, t) => {
        check(valid.slice(0, at) + ins + valid.slice(at + del));
        check(valid.slice(0, at) + t + valid.slice(at + del));
      }),
      { numRuns: 4000 },
    );
  });

  // m3: yarn's own routing (getExoticResolver, cli.js webpack module 75) is the oracle for every range shape.
  const GIT_RESOLVERS = new Set(['GitResolver', 'GitHubResolver', 'GitLabResolver', 'GistResolver', 'BitbucketResolver']);
  const scheme = fc.constantFrom('link', 'file', 'foo', 'npm', 'http', 'https', 'HTTPS', 'Link', 'git', 'git+https', 'git+ssh', 'ssh', 'github', 'gitlab', 'bitbucket', 'gist', 'javascript', 'ws', 'x.y+z-');
  const sep = fc.constantFrom(':', '://', ':/', ':///', ':\\\\');
  const auth = fc.constantFrom('', '', 'u@', 'u:p@', 'a@b@', 'git@', '%@');
  const host = fc.constantFrom('github.com', 'GitHub.com', 'gitlab.com', 'bitbucket.org', 'bitbucket.com', 'h.invalid', 'github.com.', 'github.com:22', 'github.com:', 'github.com:x', '\uff47\uff49\uff54\uff48\uff55\uff42.\uff43\uff4f\uff4d', '[::1]', 'github.com%', 'git hub.com', '', '..', '.');
  const tail = fc.constantFrom('', '/o', '/o/r', '/o/r/', '/o/r/s', '/o/r.git', '/o/r?x=1', '/o/r#' + 'a'.repeat(40), '/o/r.tgz', '\\o\\r', '/o/r/archive/x.tar.gz', '%2Fo/r', '/o r', '//o/r', '/o/r#x/y', '?a/b', '/:x/o');
  const urlish = fc.tuple(scheme, sep, auth, host, tail).map((p) => p.join(''));
  const pathish = fc.constantFrom('../a', './a', '/a', '//h/a', '.\\a', '..\\a', '\\a', 'C:\\a', 'C:/a', 'c:a', '\\\\s\\x', '..', '.', 'a/b/c', '~/a', '../a.tgz', 'a.tgz', 'x.tar.gz', 'file:x.tgz', 'link:x.tgz', 'file:../a', 'link:../a', 'FILE:../a', ' ../a', '\t../a');
  const shorthand = fc.constantFrom('o/r', 'o/r#x', '.o/r', '-o/r', 'o/r/s', 'o/r.git', 'github:o/r', 'gitlab:o/r#x', 'bitbucket:o/r', 'gist:abc', 'o/r#' + 'a'.repeat(40));
  const semverish = fc.constantFrom('^1.0.0', '1.x', '*', '', '>=1 <2', '1.2.3.4', '.', '-', '~', '01.2.3', '1.2.3-', '9007199254740992', '1 - 2', '^1 || ^2', 'x', '=1');
  const tags = fc.constantFrom('latest', 'next', 'foo bar', 'beta', 'a/./b', 'x/..', 'TAG');
  const alias = fc.tuple(fc.constantFrom('npm:', 'npm:@kitty-fixture/y@', 'npm:git@', 'npm:x@', 'yarn:', 'yarn:git@'), fc.oneof(urlish, pathish, shorthand, semverish, tags)).map(([a, b]) => a + b);
  // semver-charset soup: the adapter's "surely valid range" subset must never hide a range yarn reads from disk
  const semverSoup = fc.array(fc.constantFrom('1', '0', '01', '.', 'x', 'X', '*', '^', '~', '>', '<', '=', '-', ' ', ' - ', ' || ', '||', '999999999', '1234567890'), { maxLength: 8 }).map((t) => t.join(''));
  const range = fc.oneof(urlish, urlish, pathish, shorthand, semverish, semverSoup, tags, alias, fc.array(fc.constantFrom('.', '/', '\\', ':', '@', 'a', 'github.com', '#', ' ', 'file', 'link', '1'), { maxLength: 6 }).map((t) => t.join('')));
  const REG = 'https://registry.yarnpkg.com/@kitty-fixture/x/-/x-1.0.0.tgz';

  it('m3: routing agrees with yarn: local ranges never take a registry resolved, git hosts are never local, disk-consulting ranges carry a shadow', async () => {
    let refused = 0;
    let accepted = 0;
    await fc.assert(
      fc.property(range, (r) => {
        let y: string | null;
        try {
          y = yarnRoute(r);
        } catch {
          return; // yarn itself throws on this range: it installs nothing
        }
        const head = `${JSON.stringify(`@kitty-fixture/x@${r}`)}:\n  version "1.0.0"\n`;
        for (const body of [`  resolved "${REG}"\n  integrity sha512-GENUINE==\n`, '']) {
          let p;
          try {
            p = yarnClassicAdapter.parse(H + head + body, 'yarn.lock')[0]!;
          } catch (e) {
            expect(e).toBeInstanceOf(LockfileError);
            refused++;
            continue;
          }
          accepted++;
          const local = localRoute(r);
          if (body !== '') expect(local, `${JSON.stringify(r)} routes to ${y} but took a registry resolved`).toBeUndefined();
          if (p.source === 'link' || p.source === 'file') expect(local, JSON.stringify(r)).toBe(p.source);
          if (y !== null && GIT_RESOLVERS.has(y)) expect(['link', 'file', 'registry'], JSON.stringify(r)).not.toContain(p.source);
          // a disk-consulting range is either a file entry already (win32 path forms) or carries its shadow
          if (y === null && yarnConsultsDisk(r) && p.source !== 'file') expect(p.localShadow ?? [], JSON.stringify(r)).toContain(r);
        }
      }),
      { numRuns: 6000 },
    );
    expect(accepted).toBeGreaterThan(500);
    expect(refused).toBeGreaterThan(500);
  });

  it('m3: yarnRangeKind is the class yarn routes to (or ambiguous, which the adapter refuses)', async () => {
    const seen = new Set<string>();
    await fc.assert(
      fc.property(range, (r) => {
        let y: string | null;
        try {
          y = yarnRoute(r);
        } catch {
          return;
        }
        const k = yarnRangeKind(r);
        seen.add(k);
        const why = `${JSON.stringify(r)}: yarn ${y}, adapter ${k}`;
        if (k === 'ambiguous') return;
        // m2: GistResolver forks to GitResolver
        if (k === 'git') expect(['GitResolver', 'GistResolver'], why).toContain(y);
        if (y === 'GistResolver') expect(k, why).toBe('git');
        if (k === 'hosted-git') expect(y !== null && y !== 'GitResolver' && y !== 'GistResolver' && GIT_RESOLVERS.has(y), why).toBe(true);
        if (k === 'tarball') expect(y === 'TarballResolver' && !r.startsWith('file:'), why).toBe(true);
        if (k === 'file' || k === 'link') expect(localRoute(r), why).toBe(k);
        // 'other': yarn's npm resolver, directly or through the `npm:` / `yarn:` alias protocols
        if (k === 'other') expect((y === null || y.startsWith('RegistryResolver:')) && !win32Local(r), why).toBe(true);
      }),
      { numRuns: 6000 },
    );
    expect([...seen].sort()).toEqual(['ambiguous', 'file', 'git', 'hosted-git', 'link', 'other', 'tarball']);
  });
});
