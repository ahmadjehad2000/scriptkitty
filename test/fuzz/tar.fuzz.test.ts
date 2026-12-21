import { gzipSync } from 'node:zlib';
import * as fc from 'fast-check';
import { describe, it } from 'vitest';
import { readTarGz, TarError } from '../../src/registry/tar.js';
import { writeTar, writeTarGz } from '../helpers/tar-write.js';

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
});
