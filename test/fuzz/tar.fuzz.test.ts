import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import * as fc from 'fast-check';
import { describe, it } from 'vitest';
import { x as untar } from 'tar';
import { readTarGz, TarError } from '../../src/registry/tar.js';
import { concat, paxRecord, tarEntry, writeTar, writeTarGz, type RawEntry } from '../helpers/tar-write.js';

const LIMITS = { maxEntryBytes: 1 << 16, maxTotalBytes: 1 << 20 };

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
  it('random bytes: Map or TarError only', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 4096 }), (b) => check(b, wantedAll)),
      { numRuns: 500 },
    );
  });
  it('random bytes inside valid gzip: Map or TarError only', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 4096 }), (b) => check(new Uint8Array(gzipSync(b)), wantedAll)),
      { numRuns: 500 },
    );
  });
  it('mutated valid tar inside gzip: Map or TarError only', () => {
    fc.assert(
      fc.property(filesArb, fc.array(fc.tuple(fc.nat(8192), fc.nat(255)), { maxLength: 24 }), (files, muts) => {
        const tar = writeTar(files);
        for (const [i, v] of muts) if (i < tar.length) tar[i] = v;
        check(new Uint8Array(gzipSync(tar)), wantedAll);
      }),
      { numRuns: 500 },
    );
  });
  it('mutated gzip bytes: Map or TarError only', () => {
    fc.assert(
      fc.property(filesArb, fc.array(fc.tuple(fc.nat(2048), fc.nat(255)), { maxLength: 8 }), (files, muts) => {
        const gz = writeTarGz(files);
        for (const [i, v] of muts) if (i < gz.length) gz[i] = v;
        check(gz, wantedAll);
      }),
      { numRuns: 500 },
    );
  });

  it('differential vs node-tar (pacote options): throws TarError or agrees on every wanted path', () => {
    const top = fc.constantFrom('package/', 'package/', 'package/', 'package/', './package/', 'other/', '/', 'package//');
    const rest = fc.constantFrom('a.js', 'a.js', 'a.js', 'A.js', 'b/c.js', 'b/../a.js', './a.js', 'a.js/', 'back\\a.js', 'd', 'd/e', 'a.js ', 'a.js.');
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
      { weight: 1, arbitrary: nameArb.map((name) => [{ name, typeflag: 'K' }, { name: 'package/a.js', data: 'k' }]) },
    );
    const wantedList = ['a.js', 'A.js', 'b/c.js', 'd', 'd/e', 'a.js ', 'a.js.'];
    const wanted = new Set(wantedList);
    let accepted = 0;
    fc.assert(
      fc.property(fc.array(entryArb, { minLength: 1, maxLength: 5 }), (groups) => {
        const raw = concat([...groups.flat().map(tarEntry), new Uint8Array(1024)]);
        const gz = new Uint8Array(gzipSync(raw));
        let ours: Map<string, Uint8Array>;
        try {
          ours = readTarGz(gz, wanted);
        } catch (e) {
          if (e instanceof TarError) return;
          throw e;
        }
        accepted++;
        const dir = mkdtempSync(join(tmpdir(), 'sk-fuzz-'));
        try {
          const file = join(dir, 'p.tgz');
          writeFileSync(file, gz);
          const cwd = join(dir, 'out');
          mkdirSync(cwd);
          try {
            untar({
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
            const got = ours.get(w);
            if (onDisk === null) {
              if (got !== undefined) throw new Error(`readTarGz returned ${w} but npm extraction has no such file`);
            } else if (got === undefined || Buffer.compare(Buffer.from(got), onDisk) !== 0) {
              throw new Error(`mismatch for ${w}: npm wrote ${JSON.stringify(onDisk.toString())}, ours ${got === undefined ? 'missing' : JSON.stringify(Buffer.from(got).toString())}`);
            }
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }),
      { numRuns: 500 },
    );
    if (accepted < 25) throw new Error(`differential property barely exercised the extractor (${accepted} accepted)`);
  });
});
