import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import * as fc from 'fast-check';
import { describe, it } from 'vitest';
import { x as untar } from 'tar';
import { readTarGz, TarError } from '../../src/registry/tar.js';
import { concat, patch, paxRecord, refix, tarEntry, writeTar, writeTarGz, type RawEntry } from '../helpers/tar-write.js';

type Untar = (o: Record<string, unknown>) => void;
const untar6 = createRequire(import.meta.url)('tar6').x as Untar;
const IMPLS: [string, Untar][] = [['tar7', untar as unknown as Untar], ['tar6', untar6]];

const LIMITS = { maxEntryBytes: 1 << 16, maxTotalBytes: 1 << 20 };

/**
 * How a Node fs lookup on this OS finds a name: Windows (NTFS) and macOS (APFS) match case-insensitively, Linux
 * matches the exact bytes. So on Windows a lookup of `A.js` opens the `a.js` the extractor wrote. Trailing dots and
 * spaces are NOT folded: Node passes every path to Windows as `\\?\...` (path.toNamespacedPath), which turns off
 * Win32's trailing dot/space stripping, so `a.js ` is its own name for both node-tar and this lookup. readTarGz
 * returns exact names and refuses any archive with two entries that fold together, so the file a lookup finds on
 * disk is the one entry of the same fold class.
 */
const diskFold = (p: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p);

function check(gz: Uint8Array, wanted: Set<string>): void {
  try {
    const m = readTarGz(gz, wanted, LIMITS);
    for (const k of m.keys()) {
      if (k === '' || k.startsWith('/') || k.split('/').includes('..') || !/^[\x20-\x7e]+$/.test(k)) {
        throw new Error(`unsafe key returned: ${JSON.stringify(k)}`);
      }
    }
  } catch (e) {
    if (!(e instanceof TarError)) throw e;
  }
}

const names = ['a.js', 'b/c.js', '../x', '/abs', 'package.json', 'd/../e'];
const wantedAll = new Set([...names, 'x', 'abs', 'e', 'a', 'package/a.js']);
const filesArb = fc.dictionary(fc.constantFrom(...names), fc.string({ maxLength: 700 }), { maxKeys: 5 });

describe('readTarGz fuzz', () => {
  it('random bytes: Map or TarError only', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 4096 }), (b) => check(b, wantedAll)),
      { numRuns: 500 },
    );
  });
  it('random bytes inside valid gzip: Map or TarError only', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ maxLength: 4096 }), (b) => check(new Uint8Array(gzipSync(b)), wantedAll)),
      { numRuns: 500 },
    );
  });
  it('mutated valid tar inside gzip: Map or TarError only', async () => {
    await fc.assert(
      fc.property(filesArb, fc.array(fc.tuple(fc.nat(8192), fc.nat(255)), { maxLength: 24 }), (files, muts) => {
        const tar = writeTar(files);
        for (const [i, v] of muts) if (i < tar.length) tar[i] = v;
        check(new Uint8Array(gzipSync(tar)), wantedAll);
      }),
      { numRuns: 500 },
    );
  });
  it('mutated gzip bytes: Map or TarError only', async () => {
    await fc.assert(
      fc.property(filesArb, fc.array(fc.tuple(fc.nat(2048), fc.nat(255)), { maxLength: 8 }), (files, muts) => {
        const gz = writeTarGz(files);
        for (const [i, v] of muts) if (i < gz.length) gz[i] = v;
        check(gz, wantedAll);
      }),
      { numRuns: 500 },
    );
  });

  it('differential vs node-tar (pacote options): throws TarError or agrees on every wanted path', async () => {
    const top = fc.constantFrom('package/', 'package/', 'package/', 'package/', 'package/', 'package/', 'package/', './package/', 'other/', '/', 'package//');
    const rest = fc.constantFrom('a.js', 'a.js', 'a.js', 'b/c.js', 'b/c.js', 'd/e', 'A.js', 'b/c.js', 'b/../a.js', './a.js', 'a.js/', 'back\\a.js', 'c:a.js', 'C:a.js', 'c:/a.js', '.gitignore', '.npmignore', 'b/.gitignore', 'd', 'd/e', 'a.js ', 'a.js.');
    const nameArb = fc.tuple(top, rest).map(([t, r]) => t + r);
    const dataArb = fc.constantFrom('one', 'two', '', 'x'.repeat(600));
    const entryArb: fc.Arbitrary<RawEntry[]> = fc.oneof(
      { weight: 8, arbitrary: fc.tuple(nameArb, dataArb).map(([name, data]) => [{ name, data }]) },
      { weight: 2, arbitrary: nameArb.map((name) => [{ name, typeflag: '5' }]) },
      { weight: 2, arbitrary: fc.tuple(nameArb, nameArb).map(([name, linkname]) => [{ name, typeflag: '2', linkname }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, nameArb).map(([name, linkname]) => [{ name, typeflag: '1', linkname }]) },
      { weight: 2, arbitrary: fc.tuple(nameArb, nameArb, dataArb).map(([name, p, data]) => [{ name: 'P', typeflag: 'x', data: paxRecord('path', p) }, { name, data }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, dataArb).map(([name, data]) => [{ name: 'g', typeflag: 'g', data: paxRecord('path', name) }, { name: 'package/a.js', data }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, nameArb, dataArb).map(([name, l, data]) => [{ name: 'L', typeflag: 'L', data: l + '\0' }, { name, data }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, nameArb, dataArb).map(([name, l, data]) => [{ name: 'L', typeflag: 'L', data: l + '\0' }, { name: 'P', typeflag: 'x', data: paxRecord('path', name) }, { name: 'package/q', data }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, dataArb).map(([name, data]) => [{ name: 'P', typeflag: 'x', data: paxRecord('size', String(data.length)) }, { name, data, declaredSize: 0 }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, dataArb).map(([name, data]) => [{ name: 'P', typeflag: 'x', data: paxRecord('a b', 'v') }, { name, data }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, dataArb).map(([name, data]) => [{ name: 'P', typeflag: 'x', data: paxRecord('SCHILY.x\n27 path', 'package/a.js') }, { name, data }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, dataArb).map(([name, data]) => [{ name: 'P', typeflag: 'x', data: paxRecord('size', String(data.length + 512)) }, { name, data }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, nameArb, dataArb).map(([name, p, data]) => [{ name: 'P', typeflag: 'x', data: paxRecord('comment', 'c') }, { name: 'P', typeflag: 'x', data: paxRecord('path', p) }, { name, data }]) },
      { weight: 1, arbitrary: fc.tuple(nameArb, dataArb).map(([name, data]) => [{ name: 'P', typeflag: 'x', data: paxRecord('size', String(data.length)) }, { name: 'L', typeflag: 'L', data: 'package/a.js\0' }, { name, data }]) },
      { weight: 1, arbitrary: nameArb.map((name) => [{ name, typeflag: 'K' }, { name: 'package/a.js', data: 'k' }]) },
    );
    // [offset, bytes, eight-digit checksum]; offset -1 = leave fields alone
    const mutations: [number, string, boolean][] = [
      [-1, '', false],
      [-1, '', false],
      [-1, '', false],
      [-1, '', true],
      [157, '\0\nx', false],
      [158, '\0\n/q', false],
      [345, 'p\0\n/q', false],
      [345, 'package', false],
      [90, '\0\n/../a.js', false],
      [265, 'u\0\nx', false],
      [297, 'g', false],
      [100, '12x4567\0', false],
      [108, '0000000', false],
      [136, '12345', false],
      [124, '00000000003\0', false],
      [124, '000000000030', false],
      [329, '0000000\0', false],
      [476, '12345', false],
    ];
    const mutArb = fc.oneof(
      { weight: 5, arbitrary: fc.constant([] as [number, [number, string, boolean]][]) },
      { weight: 1, arbitrary: fc.array(fc.tuple(fc.nat(7), fc.constantFrom(...mutations)), { minLength: 1, maxLength: 2 }) },
    );
    // pacote renames .gitignore to .npmignore, so those are never valid wanted targets (readTarGz refuses them).
    const wantedList = ['a.js', 'A.js', 'b/c.js', 'd', 'd/e', 'a.js ', 'a.js.'];
    const wanted = new Set(wantedList);
    let accepted = 0;
    await fc.assert(
      fc.property(fc.array(entryArb, { minLength: 1, maxLength: 3 }), mutArb, (groups, muts) => {
        const entries = groups.flat().map(tarEntry);
        for (const [i, [off, str, eight]] of muts) {
          const e = entries[i % entries.length]!;
          if (off >= 0) patch(e, off, str, eight);
          else if (eight) refix(e, true);
        }
        const raw = concat([...entries, new Uint8Array(1024)]);
        const gz = new Uint8Array(gzipSync(raw));
        let ours: Map<string, Uint8Array>;
        try {
          ours = readTarGz(gz, wanted);
        } catch (e) {
          if (e instanceof TarError) return;
          throw e;
        }
        accepted++;
        for (const [impl, extract] of IMPLS) {
        const dir = mkdtempSync(join(tmpdir(), 'sk-fuzz-'));
        try {
          const file = join(dir, 'p.tgz');
          writeFileSync(file, gz);
          const cwd = join(dir, 'out');
          mkdirSync(cwd);
          try {
            extract({
              file,
              cwd,
              sync: true,
              strip: 1,
              noChmod: true,
              noMtime: true,
              preserveOwner: false,
              onwarn: () => {},
              filter: (_n: string, entry: unknown) => {
                const t = (entry as { type: string }).type;
                if (/Link$/.test(t)) return false;
                if (/File$/.test(t)) return true;
                return undefined as unknown as boolean;
              },
            });
          } catch {
            // extractor aborted: whatever landed on disk is still compared below
          }
          for (const w of wantedList) {
            let onDisk: Buffer | null = null;
            try {
              const st = lstatSync(join(cwd, w));
              if (st.isFile()) onDisk = readFileSync(join(cwd, w));
            } catch {
              onDisk = null;
            }
            // Linux: exactly ours.get(w). Folding filesystems: the one returned entry the lookup of w aliases.
            const same = [...ours.keys()].filter((k) => diskFold(k) === diskFold(w));
            if (same.length > 1) throw new Error(`[${impl}] readTarGz returned ${JSON.stringify(same)}, one file on this filesystem`);
            const got = same.length === 1 ? ours.get(same[0]!) : undefined;
            if (onDisk === null) {
              if (got !== undefined) throw new Error(`[${impl}] readTarGz returned ${w} but npm extraction has no such file`);
            } else if (got === undefined || Buffer.compare(Buffer.from(got), onDisk) !== 0) {
              throw new Error(`[${impl}] mismatch for ${w}: npm wrote ${JSON.stringify(onDisk.toString())}, ours ${got === undefined ? 'missing' : JSON.stringify(Buffer.from(got).toString())}`);
            }
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
        }
      }),
      // Only ~9% of archives are accepted; at 500 runs the >=40 guard failed ~1 in 4 by chance.
      { numRuns: 1000 },
    );
    if (accepted < 40) throw new Error(`differential property barely exercised the extractor (${accepted} accepted)`);
  });
});
