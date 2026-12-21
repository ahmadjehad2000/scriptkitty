import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectLockfiles, registerAdapter } from '../../src/lockfiles/detect.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { fsReader } from '../../src/util/fsread.js';
import { UsageError } from '../../src/core/model.js';

const mem = (files: Record<string, string>) => async (p: string) => files[p];
const LOCK = '{"lockfileVersion":3,"packages":{}}';

describe('detectLockfiles', () => {
  it('picks npm', async () => {
    const r = await detectLockfiles(mem({ 'package-lock.json': LOCK }));
    expect(r.map((x) => [x.path, x.adapter.pm])).toEqual([['package-lock.json', 'npm']]);
  });
  it('shrinkwrap wins over package-lock', async () => {
    const r = await detectLockfiles(mem({ 'package-lock.json': LOCK, 'npm-shrinkwrap.json': LOCK }));
    expect(r.map((x) => x.path)).toEqual(['npm-shrinkwrap.json']);
  });
  it('bun.lockb alone is an error with remedy', async () => {
    await expect(detectLockfiles(mem({ 'bun.lockb': 'x' }))).rejects.toThrow(/bun install --save-text-lockfile/);
  });
  it('no lockfile', async () => {
    await expect(detectLockfiles(mem({}))).rejects.toThrow(/no supported lockfile found/);
    await expect(detectLockfiles(mem({}))).rejects.toBeInstanceOf(LockfileError);
  });
  it('uses registered adapters, sniffing by accepts()', async () => {
    const berry = { pm: 'yarn-berry' as const, filenames: ['yarn.lock'], accepts: (c: string) => c.includes('__metadata:'), parse: () => [] };
    registerAdapter(berry);
    const r = await detectLockfiles(mem({ 'yarn.lock': '__metadata:\n  version: 8' }));
    expect(r[0]?.adapter.pm).toBe('yarn-berry');
    await expect(detectLockfiles(mem({ 'yarn.lock': '# classic' }))).rejects.toThrow(/no supported lockfile/);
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
});
