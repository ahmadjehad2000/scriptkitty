import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { verifySri } from '../../src/registry/integrity.js';
import { readTarGz, TarError } from '../../src/registry/tar.js';
import { concat, paxRecord, tarEntry, writeTarGz, type RawEntry } from '../helpers/tar-write.js';

const dec = new TextDecoder();
const text = (m: Map<string, Uint8Array>, k: string): string | undefined => {
  const v = m.get(k);
  return v === undefined ? undefined : dec.decode(v);
};
const gz = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(gzipSync(concat([...parts, new Uint8Array(1024)])));
const f = (name: string, data = 'x', extra: Partial<RawEntry> = {}): Uint8Array => tarEntry({ name, data, ...extra });
const W = new Set(['install.js', 'a', 'b']);
const rejects = (...parts: Uint8Array[]): void => {
  expect(() => readTarGz(gz(...parts), W)).toThrow(TarError);
};

describe('verifySri', () => {
  const data = new TextEncoder().encode('hello');
  const b64 = (algo: string): string => `${algo}-${createHash(algo).update(data).digest('base64')}`;

  it('accepts matching and rejects mismatching digests for each algorithm', () => {
    for (const a of ['sha512', 'sha384', 'sha256', 'sha1']) {
      expect(verifySri(data, b64(a))).toBe(true);
      expect(verifySri(new TextEncoder().encode('hellO'), b64(a))).toBe(false);
    }
  });
  it('rejects empty, unknown-only and malformed input', () => {
    expect(verifySri(data, '')).toBe(false);
    expect(verifySri(data, 'md5-XUFAKrxLKna5cZ2REBfFkg==')).toBe(false);
    expect(verifySri(data, 'sha512-')).toBe(false);
    expect(verifySri(data, 'sha512-!!!!')).toBe(false);
    expect(verifySri(data, 'garbage')).toBe(false);
  });
  it('accepts sha1 only when no stronger algorithm is present', () => {
    expect(verifySri(data, b64('sha1'))).toBe(true);
    expect(verifySri(data, `${b64('sha1')} sha512-AAAA`)).toBe(false);
    expect(verifySri(data, `${b64('sha1')} ${b64('sha256')}`)).toBe(true);
    expect(verifySri(data, `sha256-AAAA ${b64('sha1')}`)).toBe(false);
  });
  it('matches ANY token of the strongest algorithm; ignores unknown algorithms', () => {
    expect(verifySri(data, `sha512-AAAA ${b64('sha512')}`)).toBe(true);
    expect(verifySri(data, `md5-xx\t${b64('sha384')}  `)).toBe(true);
    expect(verifySri(data, `${b64('sha512').replace(/.$/, 'A')} ${b64('sha256')}`)).toBe(false);
  });
});

describe('readTarGz', () => {
  it('round-trips the wanted subset and strips the first segment', () => {
    const m = readTarGz(writeTarGz({ 'package.json': '{}', 'a/b.js': 'x', 'c.js': 'y' }), new Set(['package.json', 'a/b.js', 'nope']));
    expect([...m.keys()].sort()).toEqual(['a/b.js', 'package.json']);
    expect(text(m, 'a/b.js')).toBe('x');
  });
  it('strips whatever the first segment is called', () => {
    const m = readTarGz(writeTarGz({ 'i.js': 'x' }, { prefix: 'foo-1.0/' }), new Set(['i.js']));
    expect(text(m, 'i.js')).toBe('x');
  });
  it('accepts typeflag 7, directories (with or without slash), and ustar prefix', () => {
    const m = readTarGz(
      gz(f('package/', '', { typeflag: '5' }), f('package/d', '', { typeflag: '5' }), f('package/install.js', 'EVIL', { typeflag: '7' }), f('b', 'p', { prefix: 'package/d' })),
      new Set(['install.js', 'd/b']),
    );
    expect(text(m, 'install.js')).toBe('EVIL');
    expect(text(m, 'd/b')).toBe('p');
  });
  it('supports GNU longname (L) and pax path, later meta wins', () => {
    const long = 'package/' + 'd/'.repeat(80) + 'f.js';
    const lp = 'd/'.repeat(80) + 'f.js';
    const L = tarEntry({ name: '././@LongLink', typeflag: 'L', data: long + '\0' });
    const X = tarEntry({ name: 'P', typeflag: 'x', data: paxRecord('path', long) });
    expect(readTarGz(gz(L, f('package/s')), new Set([lp])).size).toBe(1);
    expect(readTarGz(gz(X, f('package/s')), new Set([lp])).size).toBe(1);
    const other = tarEntry({ name: 'P', typeflag: 'x', data: paxRecord('path', 'package/o') });
    expect([...readTarGz(gz(other, L, f('package/s')), new Set([lp, 'o'])).keys()]).toEqual([lp]);
    expect([...readTarGz(gz(L, other, f('package/s')), new Set([lp, 'o'])).keys()]).toEqual(['o']);
  });
  it('applies pax size to the next entry and ignores allowed pax keys', () => {
    const m = readTarGz(
      gz(
        tarEntry({ name: 'P', typeflag: 'x', data: paxRecord('size', '3') + paxRecord('mtime', '1.5') + paxRecord('SCHILY.x', 'y') + paxRecord('comment', 'hi') }),
        f('package/a', 'abc', { declaredSize: 0 }),
        f('package/b', 'z'),
      ),
      W,
    );
    expect(text(m, 'a')).toBe('abc');
    expect(text(m, 'b')).toBe('z');
  });

  describe('strict canonical rejection (differential-harness cases)', () => {
    const benign = f('package/install.js', 'BENIGN');
    const evil = f('package/install.js', 'EVIL');
    const px = (k: string, v: string): Uint8Array => tarEntry({ name: 'P', typeflag: 'x', data: paxRecord(k, v) });
    it.each<[string, () => Uint8Array[]]>([
      ['symlink after file', () => [benign, f('package/install.js', '', { typeflag: '2', linkname: 'x' })]],
      ['hardlink', () => [f('package/a', '', { typeflag: '1', linkname: 'package/install.js' })]],
      ['char device', () => [f('package/a', '', { typeflag: '3' })]],
      ['dir after file at same path', () => [benign, f('package/install.js', '', { typeflag: '5' })]],
      ['absolute path', () => [benign, f('/install.js', 'EVIL')]],
      ['./package prefix', () => [f('./package/install.js')]],
      ['./install.js', () => [f('./install.js')]],
      ['dot segment inside', () => [f('package/./install.js')]],
      ['dotdot inside', () => [evil, f('package/a/../install.js', 'BENIGN')]],
      ['dotdot escape', () => [f('package/../x')]],
      ['double slash', () => [benign, f('package//install.js', 'EVIL')]],
      ['exact duplicate', () => [evil, benign]],
      ['pax path with NUL', () => [benign, px('path', 'package/install.js\0junk'), f('package/zzz')]],
      ['pax path with newline', () => [benign, px('path', 'package/x\ny'), evil]],
      ['pax linkpath', () => [px('linkpath', 'x'), f('package/a')]],
      ['pax unknown key', () => [px('weird', 'x'), f('package/a')]],
      ['malformed pax length', () => [tarEntry({ name: 'P', typeflag: 'x', data: '99 path=package/a\n' }), f('package/zzz')]],
      ['pax record without newline', () => [tarEntry({ name: 'P', typeflag: 'x', data: '15 path=package/a' }), f('package/zzz')]],
      ['pax g global header', () => [tarEntry({ name: 'g', typeflag: 'g', data: paxRecord('path', 'package/a') }), benign]],
      ['pax g global size', () => [tarEntry({ name: 'g', typeflag: 'g', data: paxRecord('size', '512') }), benign]],
      ['GNU K longlink', () => [tarEntry({ name: 'K', typeflag: 'K', data: 'target\0' }), benign]],
      ['old GNU N', () => [benign, tarEntry({ name: 'N', typeflag: 'N', data: 'package/install.js\0' }), f('package/zzz')]],
      ['old X extended', () => [benign, tarEntry({ name: 'P', typeflag: 'X', data: paxRecord('path', 'package/install.js') }), f('package/zzz')]],
      ['unknown typeflag', () => [benign, f('package/install.js', 'EVIL', { typeflag: 'Z' })]],
      ['empty L', () => [benign, tarEntry({ name: 'L', typeflag: 'L', data: '' }), evil]],
      ['L with only NUL', () => [tarEntry({ name: 'L', typeflag: 'L', data: '\0' }), evil]],
      ['L over 1 MiB', () => [benign, tarEntry({ name: 'L', typeflag: 'L', data: 'package/' + 'a'.repeat(1100000) + '\0' }), evil]],
      ['meta with no following entry', () => [benign, px('path', 'package/x')]],
      ['meta followed by symlink', () => [px('path', 'package/x'), f('package/s', '', { typeflag: '2', linkname: 'y' })]],
      ['dir with non-zero size hides header', () => [benign, f('package/d/', '', { typeflag: '5', declaredSize: 1024, data: evil })]],
      ['file ending in slash hides header', () => [benign, f('package/d/', '', { data: evil })]],
      ['linkname on file hides header', () => [benign, f('package/README', '', { linkname: 'x', data: evil })]],
      ['empty name hides header', () => [benign, f('', '', { data: evil })]],
      ['GNU magic with prefix bytes', () => [benign, f('q/install.js', 'EVIL', { magic: 'ustar  \0', prefix: 'a' })]],
      ['v7 empty magic', () => [f('package/a', 'x', { magic: '\0\0\0\0\0\0\0\0' })]],
      ['case variant', () => [benign, f('package/INSTALL.js', 'EVIL')]],
      ['trailing dot variant', () => [benign, f('package/install.js.', 'EVIL')]],
      ['trailing space variant', () => [benign, f('package/install.js ', 'EVIL')]],
      ['backslash', () => [benign, f('package\\install.js', 'EVIL')]],
      ['non-ASCII', () => [f('package/sp\u00e9cial')]],
      ['control char', () => [f('package/ctl\x01')]],
      ['no path below top segment', () => [f('package')]],
      ['file and directory collide', () => [f('package/d', 'x'), f('package/d/e', 'y')]],
      ['dir and file collide', () => [f('package/d/', '', { typeflag: '5' }), f('package/d', 'y')]],
      ['bad checksum', () => [f('package/a', 'x', { badChecksum: true })]],
    ])('%s', (_n, mk) => rejects(...mk()));

    it('rejects data after the end blocks, accepts zero padding', () => {
      const body = f('package/a', 'x');
      const junk = new Uint8Array(512).fill(1);
      expect(() => readTarGz(new Uint8Array(gzipSync(concat([body, new Uint8Array(1024), junk]))), W)).toThrow(TarError);
      expect(() => readTarGz(new Uint8Array(gzipSync(concat([body, new Uint8Array(512), f('package/b')]))), W)).toThrow(TarError);
      expect(text(readTarGz(new Uint8Array(gzipSync(concat([body, new Uint8Array(4096)]))), W), 'a')).toBe('x');
    });
    it('enforces maxEntries', () => {
      const g = writeTarGz({ a: '1', b: '2', c: '3' });
      expect(() => readTarGz(g, W, { maxEntryBytes: 99, maxTotalBytes: 1e6, maxEntries: 2 })).toThrow(TarError);
      expect(readTarGz(g, W, { maxEntryBytes: 99, maxTotalBytes: 1e6, maxEntries: 3 }).size).toBe(2);
    });
  });

  it('rejects a declared 2 GiB entry before reading it', () => {
    expect(() => readTarGz(gz(tarEntry({ name: 'package/big', declaredSize: 2 * 1024 ** 3, data: 'x' })), new Set(['big']))).toThrow(TarError);
  });
  it('rejects a GNU base-256 size over the limit, accepts a small one', () => {
    const big = new Uint8Array(12);
    big[0] = 0x80;
    big[7] = 0x7f;
    big[11] = 0xff;
    expect(() => readTarGz(gz(tarEntry({ name: 'package/big', rawSizeField: big })), new Set(['big']))).toThrow(TarError);
    const small = new Uint8Array(12);
    small[0] = 0x80;
    small[11] = 3;
    expect(text(readTarGz(gz(tarEntry({ name: 'package/s', rawSizeField: small, data: 'abc' })), new Set(['s'])), 's')).toBe('abc');
  });
  it('enforces maxEntryBytes and maxTotalBytes across wanted and unwanted entries', () => {
    const g = writeTarGz({ a: 'x'.repeat(100), b: 'y'.repeat(100), c: 'z'.repeat(100) });
    expect(() => readTarGz(g, new Set(['a']), { maxEntryBytes: 99, maxTotalBytes: 1e6 })).toThrow(TarError);
    expect(() => readTarGz(g, new Set(['a']), { maxEntryBytes: 100, maxTotalBytes: 299 })).toThrow(TarError);
    expect(readTarGz(g, new Set(['a']), { maxEntryBytes: 100, maxTotalBytes: 300 }).size).toBe(1);
  });
  it('bounds gunzip output (decompression bomb)', () => {
    const g = writeTarGz({ a: 'x'.repeat(5_000_000) });
    expect(() => readTarGz(g, new Set(['a']), { maxEntryBytes: 10_000_000, maxTotalBytes: 1_000_000 })).toThrow(TarError);
  });
  it('rejects truncated gzip, non-gzip and truncated entry data', () => {
    const g = writeTarGz({ a: 'x'.repeat(2000) });
    expect(() => readTarGz(g.subarray(0, g.length - 20), new Set(['a']))).toThrow(TarError);
    expect(() => readTarGz(new TextEncoder().encode('not gzip'), new Set(['a']))).toThrow(TarError);
    const cut = tarEntry({ name: 'package/a', data: 'x'.repeat(2000) }).subarray(0, 1000);
    expect(() => readTarGz(new Uint8Array(gzipSync(cut)), new Set(['a']))).toThrow(TarError);
  });
  it('rejects a non-octal size field', () => {
    const bad = new TextEncoder().encode('zzzzzzzzzzz\0');
    expect(() => readTarGz(gz(tarEntry({ name: 'package/a', rawSizeField: bad })), new Set(['a']))).toThrow(TarError);
  });
  it('accepts a missing terminator and an empty archive', () => {
    expect(text(readTarGz(new Uint8Array(gzipSync(f('package/a', 'x'))), W), 'a')).toBe('x');
    expect(readTarGz(new Uint8Array(gzipSync(new Uint8Array(0))), W).size).toBe(0);
  });
});
