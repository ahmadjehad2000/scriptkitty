import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { denoAdapter } from '../../src/lockfiles/deno.js';
import { detectLockfiles, registerAdapter, registeredAdapters, restoreAdapters, unregisterAdapter } from '../../src/lockfiles/detect.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { fsExists, fsReader } from '../../src/util/fsread.js';
import { UsageError } from '../../src/core/model.js';

const mem = (files: Record<string, string>) => async (p: string) => files[p];
const det = (files: Record<string, string>) => detectLockfiles(mem(files), async (p) => files[p] !== undefined);
const LOCK = '{"lockfileVersion":3,"packages":{}}';

describe('detectLockfiles', () => {
  it('picks npm', async () => {
    const r = await det({ 'package-lock.json': LOCK });
    expect(r.map((x) => [x.path, x.adapter.pm])).toEqual([['package-lock.json', 'npm']]);
  });
  it('shrinkwrap wins over package-lock', async () => {
    const r = await det({ 'package-lock.json': LOCK, 'npm-shrinkwrap.json': LOCK });
    expect(r.map((x) => x.path)).toEqual(['npm-shrinkwrap.json']);
  });
  it('bun.lockb alone is an error with remedy', async () => {
    await expect(det({ 'bun.lockb': 'x' })).rejects.toThrow(/bun install --save-text-lockfile/);
  });
  it('bun.lockb beside another lockfile is still an error; with bun.lock it is fine', async () => {
    await expect(det({ 'package-lock.json': LOCK, 'bun.lockb': 'x' })).rejects.toThrow(/bun install --save-text-lockfile/);
    const r = await det({ 'package-lock.json': LOCK, 'bun.lockb': 'x', 'bun.lock': '{}' });
    expect(r.map((x) => [x.path, x.adapter.pm])).toEqual([
      ['package-lock.json', 'npm'],
      ['bun.lock', 'bun'],
    ]);
  });
  it('a listed lockfile with no accepting adapter fails closed', async () => {
    const before = registeredAdapters();
    unregisterAdapter(denoAdapter);
    try {
      await expect(det({ 'package-lock.json': LOCK, 'deno.lock': '{}' })).rejects.toThrow(/unsupported lockfile format: "deno.lock"/);
    } finally {
      restoreAdapters(before);
    }
    // m4: the registry's order is what it was
    expect(registeredAdapters()).toEqual(before);
  });
  it('no lockfile', async () => {
    await expect(det({})).rejects.toThrow(/no supported lockfile found/);
    await expect(det({})).rejects.toBeInstanceOf(LockfileError);
  });
  it('uses registered adapters, sniffing by accepts()', async () => {
    const berry = { pm: 'yarn-berry' as const, filenames: ['yarn.lock'], accepts: (c: string) => c.includes('__metadata:'), parse: () => [] };
    registerAdapter(berry);
    const r = await det({ 'yarn.lock': '__metadata:\n  version: 8' });
    expect(r[0]?.adapter.pm).toBe('yarn-berry');
    await expect(det({ 'yarn.lock': '# classic' })).rejects.toThrow(/unsupported lockfile format: "yarn.lock"/);
  });
});

describe('fsReader', () => {
  const root = mkdtempSync(join(tmpdir(), 'kitty-fs-'));
  writeFileSync(join(root, 'a.txt'), 'hi');
  const outside = mkdtempSync(join(tmpdir(), 'kitty-out-'));
  writeFileSync(join(outside, 's.txt'), 'secret');
  mkdirSync(join(root, 'sub'));
  symlinkSync(join(outside, 's.txt'), join(root, 'sub', 'link.txt'));
  const read = fsReader(root);
  it('enforces maxBytes', async () => {
    await expect(fsReader(root, { maxBytes: 1 })('a.txt')).rejects.toThrow(/file too large/);
    expect(await fsReader(root, { maxBytes: 2 })('a.txt')).toBe('hi');
  });
  it('size limit does not hide bun.lockb; exists never reads', async () => {
    writeFileSync(join(root, 'bun.lockb'), 'x'.repeat(10));
    const exists = fsExists(root);
    expect(await exists('bun.lockb')).toBe(true);
    expect(await exists('nope')).toBe(false);
    await expect(exists('../x')).rejects.toBeInstanceOf(UsageError);
    await expect(detectLockfiles(fsReader(root, { maxBytes: 5 }), exists)).rejects.toThrow(/bun install --save-text-lockfile/);
  });
  it('ENAMETOOLONG maps to UsageError', async () => {
    // Windows never reports ENAMETOOLONG for an over-long name component: it answers ENOENT (an invalid name, seen on
    // windows-latest), and no file can exist under that name, so "missing" is the right answer there. Everywhere
    // else the OS's ENAMETOOLONG must become a UsageError.
    if (process.platform === 'win32') expect(await read('a'.repeat(5000))).toBeUndefined();
    else await expect(read('a'.repeat(5000))).rejects.toBeInstanceOf(UsageError);
  });
  it('directories read as undefined', async () => {
    expect(await read('sub')).toBeUndefined();
  });
  it('reads and returns undefined for missing', async () => {
    expect(await read('a.txt')).toBe('hi');
    expect(await read('nope.txt')).toBeUndefined();
  });
  it('rejects unsafe paths', async () => {
    for (const p of ['/etc/passwd', '../x', 'a/../../x', 'a\\b', 'a\0b']) {
      await expect(read(p)).rejects.toBeInstanceOf(UsageError);
    }
  });
  it('does not follow symlinks out of root', async () => {
    await expect(read('sub/link.txt')).rejects.toBeInstanceOf(UsageError);
  });
  it('R52: list names a directory\'s entries with their kind; missing or a file → undefined', async () => {
    const byName = (es: { name: string; kind: string }[] | undefined) => Object.fromEntries((es ?? []).map((e) => [e.name, e.kind]));
    expect(byName(await read.list!(''))).toMatchObject({ 'a.txt': 'file', sub: 'dir' });
    expect(byName(await read.list!('sub'))).toEqual({ 'link.txt': 'other' });
    expect(await read.list!('nope')).toBeUndefined();
    expect(await read.list!('a.txt')).toBeUndefined();
  });
  it('R52: list rejects unsafe paths and directories that resolve outside the root', async () => {
    symlinkSync(outside, join(root, 'outdir'));
    for (const p of ['/etc', '../x', 'a/../../x', 'a\\b', 'a\0b', 'outdir']) {
      await expect(read.list!(p)).rejects.toBeInstanceOf(UsageError);
    }
  });
});
