import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { UsageError } from '../../src/core/model.js';
import { gitHeadSha, gitReader, locateGit, trackedLockfiles } from '../../src/util/git.js';

const tmp = mkdtempSync(join(tmpdir(), 'scriptkitty-git-'));
const repo = join(tmp, 'repo');

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function write(rel: string, text: string): void {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

let first = '';
let second = '';

beforeAll(() => {
  mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.name', 'kitty-fixture');
  git(repo, 'config', 'user.email', 'kitty-fixture@example.invalid');
  write('package.json', '{"name":"@kitty-fixture/root","v":1}\n');
  write('sub/dir/inner.txt', 'inner v1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  first = git(repo, 'rev-parse', 'HEAD');
  write('package.json', '{"name":"@kitty-fixture/root","v":2}\n');
  write('later.txt', 'later\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'second');
  second = git(repo, 'rev-parse', 'HEAD');
  // An uncommitted file exists on disk only.
  write('untracked.txt', 'disk only\n');
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

async function usageError(p: Promise<unknown>): Promise<UsageError> {
  const e: unknown = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(UsageError);
  return e as UsageError;
}

describe('gitReader', () => {
  it('reads a file as of the ref, not the working tree', async () => {
    const g = gitReader(repo, first);
    expect(await g.read('package.json')).toBe('{"name":"@kitty-fixture/root","v":1}\n');
    expect(await gitReader(repo, 'HEAD').read('package.json')).toBe('{"name":"@kitty-fixture/root","v":2}\n');
    expect(await gitReader(repo, 'HEAD~1').read('package.json')).toBe('{"name":"@kitty-fixture/root","v":1}\n');
    expect(await gitReader(repo, 'main').read('later.txt')).toBe('later\n');
  });

  it('missing file → undefined / false (absent at ref, on disk only, or a directory)', async () => {
    const g = gitReader(repo, first);
    expect(await g.read('later.txt')).toBeUndefined();
    expect(await g.exists('later.txt')).toBe(false);
    expect(await g.read('untracked.txt')).toBeUndefined();
    expect(await g.read('nope/deeper.json')).toBeUndefined();
    expect(await g.read('sub')).toBeUndefined();
    expect(await g.exists('sub')).toBe(false);
    expect(await g.exists('package.json')).toBe(true);
    expect(await g.exists('sub/dir/inner.txt')).toBe(true);
  });

  it('paths are relative to cwd inside the repository', async () => {
    const g = gitReader(join(repo, 'sub'), second);
    expect(await g.read('dir/inner.txt')).toBe('inner v1\n');
    expect(await g.read('package.json')).toBeUndefined();
  });

  it('rejects unsafe paths like fsReader', async () => {
    const g = gitReader(repo, 'HEAD');
    for (const p of ['/etc/passwd', '../x', 'a/../package.json', 'a\\b', 'a\0b', '']) {
      await usageError(g.read(p));
    }
  });

  it('unknown ref → UsageError naming the ref and fetch-depth: 0 (Review Focus 5)', async () => {
    const e = await usageError(gitReader(repo, 'deadbeef'.repeat(5)).read('package.json'));
    expect(e.message).toBe(
      `base ref "${'deadbeef'.repeat(5)}" not found; in CI use actions/checkout with fetch-depth: 0`,
    );
    await usageError(gitReader(repo, 'no-such-branch').exists('package.json'));
  });

  it('option-injection and malformed refs are rejected before git runs', () => {
    for (const ref of ['--output=x', '-p', '', 'a b', 'HEAD:package.json', 'a;rm', '$(x)']) {
      expect(() => gitReader(repo, ref), ref).toThrow(UsageError);
    }
    expect(() => gitReader(repo, 'HEAD@{1}')).not.toThrow();
  });

  it('shallow clone asked for the parent commit → the fetch-depth UsageError', async () => {
    const clone = join(tmp, 'shallow');
    git(tmp, 'clone', '-q', '--depth', '1', pathToFileURL(repo).href, clone);
    expect(await gitReader(clone, second).read('package.json')).toBe('{"name":"@kitty-fixture/root","v":2}\n');
    const e = await usageError(gitReader(clone, first).read('package.json'));
    expect(e.message).toContain('fetch-depth: 0');
    expect(e.message).toContain(first);
    await usageError(gitReader(clone, 'HEAD~1').read('package.json'));
  });

  it.skipIf(process.platform === 'win32')('a symlink at the ref: exists() is false and read() refuses', async () => {
    const dir = join(tmp, 'links');
    mkdirSync(dir);
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'kitty-fixture');
    git(dir, 'config', 'user.email', 'kitty-fixture@example.invalid');
    writeFileSync(join(dir, 'real.json'), '{}\n');
    symlinkSync('real.json', join(dir, 'package-lock.json'));
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'links');
    const g = gitReader(dir, 'HEAD');
    expect(await g.exists('real.json')).toBe(true);
    expect(await g.exists('package-lock.json')).toBe(false);
    const e = await usageError(g.read('package-lock.json'));
    expect(e.message).toContain('symbolic link');
  });

  it.skipIf(process.platform === 'win32')('git killed by a signal → UsageError', async () => {
    const bin = join(tmp, 'fake-bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nkill -KILL $$\n');
    chmodSync(join(bin, 'git'), 0o755);
    const saved = process.env['PATH'];
    process.env['PATH'] = bin;
    try {
      const e = await usageError(gitReader(repo, 'HEAD').read('package.json'));
      expect(e.message).toContain('SIGKILL');
    } finally {
      process.env['PATH'] = saved;
    }
  });

  it('R52: read.list names a tree\'s entries at the ref with their kind; missing or a blob → undefined', async () => {
    const g = gitReader(repo, 'HEAD');
    const byName = (es: { name: string; kind: string }[] | undefined) => Object.fromEntries((es ?? []).map((e) => [e.name, e.kind]));
    expect(byName(await g.read.list!(''))).toEqual({ 'package.json': 'file', 'later.txt': 'file', sub: 'dir' });
    expect(byName(await g.read.list!('sub'))).toEqual({ dir: 'dir' });
    expect(byName(await g.read.list!('sub/dir'))).toEqual({ 'inner.txt': 'file' });
    expect(byName(await gitReader(repo, first).read.list!(''))).toEqual({ 'package.json': 'file', sub: 'dir' });
    expect(await g.read.list!('nope')).toBeUndefined();
    expect(await g.read.list!('package.json')).toBeUndefined();
    // relative to a cwd inside the repository
    expect(byName(await gitReader(join(repo, 'sub'), 'HEAD').read.list!(''))).toEqual({ dir: 'dir' });
    for (const p of ['/etc', '../x', 'a\\b', 'a\0b']) await usageError(g.read.list!(p));
  });

  it.skipIf(process.platform === 'win32')('R52: read.list reports a symlink at the ref as kind "other"', async () => {
    const dir = join(tmp, 'listlinks');
    mkdirSync(dir);
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'kitty-fixture');
    git(dir, 'config', 'user.email', 'kitty-fixture@example.invalid');
    mkdirSync(join(dir, 'real'));
    writeFileSync(join(dir, 'real', 'package.json'), '{}');
    symlinkSync('real', join(dir, 'Latest'));
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'links');
    const es = await gitReader(dir, 'HEAD').read.list!('');
    expect(Object.fromEntries((es ?? []).map((e) => [e.name, e.kind]))).toEqual({ Latest: 'other', real: 'dir' });
  });

  it('outside a git repository → UsageError', async () => {
    const plain = mkdtempSync(join(tmp, 'plain-'));
    await usageError(gitReader(plain, 'HEAD').read('package.json'));
  });

  it('enforces the 50 MiB file limit', async () => {
    const big = join(tmp, 'big');
    mkdirSync(big);
    git(big, 'init', '-q');
    git(big, 'config', 'user.name', 'kitty-fixture');
    git(big, 'config', 'user.email', 'kitty-fixture@example.invalid');
    writeFileSync(join(big, 'huge.json'), Buffer.alloc(50 * 1024 * 1024 + 1, 0x20));
    git(big, 'add', '.');
    git(big, 'commit', '-q', '-m', 'big');
    const e = await usageError(gitReader(big, 'HEAD').read('huge.json'));
    expect(e.message).toContain('too large');
  }, 30_000);
});

describe('R67c: digest hashes the raw bytes (fsReader and gitReader alike)', () => {
  it('two files that decode to the same string have different digests', async () => {
    const { createHash } = await import('node:crypto');
    const { fsReader } = await import('../../src/util/fsread.js');
    const dir = join(tmp, 'bytes');
    mkdirSync(dir);
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'kitty-fixture');
    git(dir, 'config', 'user.email', 'kitty-fixture@example.invalid');
    // 0x80 and 0x81 are both invalid UTF-8: `read` decodes either to U+FFFD
    const a = Buffer.from([0x50, 0x4b, 0x80, 0x00]);
    const b = Buffer.from([0x50, 0x4b, 0x81, 0x00]);
    writeFileSync(join(dir, 'a.zip'), a);
    writeFileSync(join(dir, 'b.zip'), b);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'bytes');
    const sha = (x: Buffer) => createHash('sha256').update(x).digest('hex');
    for (const r of [fsReader(dir), gitReader(dir, 'HEAD').read]) {
      expect(await r('a.zip')).toBe(await r('b.zip'));
      expect(await r.digest!('a.zip')).toEqual({ sha256: sha(a), size: 4 });
      expect(await r.digest!('b.zip')).toEqual({ sha256: sha(b), size: 4 });
      expect(await r.digest!('missing.zip')).toBeUndefined();
    }
  });
});

describe('R70: linkTarget gives a symlink\'s target (fsReader and gitReader alike)', () => {
  it.skipIf(process.platform === 'win32')('the same target from the working tree and the ref; undefined for a file or nothing', async () => {
    const { fsReader } = await import('../../src/util/fsread.js');
    const dir = join(tmp, 'links');
    mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'kitty-fixture');
    git(dir, 'config', 'user.email', 'kitty-fixture@example.invalid');
    writeFileSync(join(dir, 'node_modules', 'f.js'), 'x');
    symlinkSync('../f.js', join(dir, 'node_modules', '.bin', 'f'));
    symlinkSync('/etc/passwd', join(dir, 'node_modules', '.bin', 'out'));
    git(dir, 'add', '-f', '.');
    git(dir, 'commit', '-q', '-m', 'links');
    for (const r of [fsReader(dir), gitReader(dir, 'HEAD').read]) {
      expect(await r.linkTarget!('node_modules/.bin/f')).toBe('../f.js');
      expect(await r.linkTarget!('node_modules/.bin/out')).toBe('/etc/passwd');
      expect(await r.linkTarget!('node_modules/f.js')).toBeUndefined();
      expect(await r.linkTarget!('node_modules/none')).toBeUndefined();
      await expect(r.linkTarget!('../x')).rejects.toBeInstanceOf(UsageError);
    }
  });
});

describe('I1: git is an absolute path from PATH, never from the checkout', () => {
  const realGit = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0]!.trim();
  const realGitDir = dirname(realGit);
  const PLANTED = ['git', 'git.exe', 'git.com', 'git.cmd'];

  /** A committed checkout with `git`, `git.exe`, `git.com` and `git.cmd` that leave a marker when run. */
  function plantedCheckout(name: string): string {
    const dir = join(tmp, name);
    mkdirSync(join(dir, 'bin'), { recursive: true });
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 'kitty-fixture');
    git(dir, 'config', 'user.email', 'kitty-fixture@example.invalid');
    writeFileSync(join(dir, 'package.json'), '{"name":"@kitty-fixture/root"}\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'base');
    for (const where of ['', 'bin']) {
      for (const f of PLANTED) {
        const file = join(dir, where, f);
        writeFileSync(file, `#!/bin/sh\necho ran > "${join(dir, `MARKER-${where || 'root'}-${f}`)}"\nexit 0\n`);
        chmodSync(file, 0o755);
      }
    }
    return dir;
  }
  const markers = (dir: string): string[] => readdirSync(dir).filter((f) => f.startsWith('MARKER-'));

  let savedPath: string | undefined;
  beforeAll(() => {
    savedPath = process.env['PATH'];
  });
  afterEach(() => {
    process.env['PATH'] = savedPath;
  });

  it.skipIf(process.platform === 'win32')(
    'planted git, git.exe, git.com and git.cmd in the checkout never run, whatever PATH says (empty, `.`, relative, inside the checkout)',
    async () => {
      const dir = plantedCheckout('planted');
      // an empty entry and `.` mean the current directory to execvp; `bin` is relative; the others are inside the checkout
      process.env['PATH'] = ['', '.', 'bin', dir, join(dir, 'bin'), join(dir, 'bin', '..'), realGitDir].join(delimiter);
      const r = gitReader(dir, 'HEAD');
      expect(await r.read('package.json')).toBe('{"name":"@kitty-fixture/root"}\n');
      expect(await gitHeadSha(dir)).toMatch(/^[0-9a-f]{40}$/);
      expect(markers(dir)).toEqual([]);
    },
  );

  it.skipIf(process.platform === 'win32')('no git outside the checkout → a usage error, and nothing planted runs', async () => {
    const dir = plantedCheckout('planted-only');
    process.env['PATH'] = ['', '.', 'bin', dir, join(dir, 'bin')].join(delimiter);
    const e = await usageError(gitReader(dir, 'HEAD').read('package.json'));
    expect(e.message).toMatch(/cannot find git/);
    expect(await gitHeadSha(dir)).toBeUndefined();
    expect(markers(dir)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('a PATH symlink into the checkout is skipped (realpath compare)', async () => {
    const dir = plantedCheckout('planted-link');
    const link = join(tmp, 'link-to-planted-bin');
    symlinkSync(join(dir, 'bin'), link);
    process.env['PATH'] = [link, realGitDir].join(delimiter);
    expect(await gitReader(dir, 'HEAD').read('package.json')).toBeDefined();
    expect(markers(dir)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('R105/N1: trackedLockfiles is best-effort: a git that cannot even start gives undefined, never a throw', async () => {
    const dir = plantedCheckout('n1');
    const bin = mkdtempSync(join(tmp, 'n1-bin-'));
    // executable bit, but not a program (glibc's execvp hands it to /bin/sh, which fails): no list, no throw
    writeFileSync(join(bin, 'git'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    chmodSync(join(bin, 'git'), 0o755);
    process.env['PATH'] = bin;
    expect(await trackedLockfiles(dir, ['package-lock.json'])).toBeUndefined();
    process.env['PATH'] = '';
    expect(await trackedLockfiles(dir, ['package-lock.json'])).toBeUndefined();
    expect(markers(dir)).toEqual([]);
  });

  it('locateGit (Windows rules): only absolute PATH entries outside the checkout, git.com/git.exe, never git.cmd or the cwd', async () => {
    const files = new Set([
      'C:\\repo\\git.exe',
      'C:\\repo\\git.com',
      'C:\\repo\\git.cmd',
      'C:\\repo\\tools\\git.exe',
      'C:\\Tools\\git.cmd',
      'C:\\Program Files\\Git\\cmd\\git.exe',
    ]);
    const fs = {
      isExecutableFile: async (p: string) => files.has(p),
      realpath: async (p: string) => (p.toLowerCase() === 'c:\\link' ? 'C:\\repo\\tools' : p),
      exists: async (p: string) => p === 'C:\\repo\\.git',
    };
    const env = { Path: ['', '.', 'tools', 'C:\\repo', 'c:\\REPO\\tools', 'C:\\link', 'C:\\Tools', 'C:\\Program Files\\Git\\cmd'].join(';') };
    expect(await locateGit({ platform: 'win32', cwd: 'C:\\repo', env, fs })).toBe('C:\\Program Files\\Git\\cmd\\git.exe');
    // the repository root counts as the checkout even from a subdirectory
    expect(await locateGit({ platform: 'win32', cwd: 'C:\\repo\\sub', env, fs })).toBe('C:\\Program Files\\Git\\cmd\\git.exe');
    await expect(locateGit({ platform: 'win32', cwd: 'C:\\repo', env: { PATH: 'C:\\repo;C:\\Tools;.' }, fs })).rejects.toThrow(/cannot find git/);
  });
});
