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
  it('normalizes ./ prefixes', () => {
    const m = readTarGz(writeTarGz({ 'i.js': 'x' }, { prefix: './package/' }), new Set(['i.js']));
    expect(text(m, 'i.js')).toBe('x');
  });
  it('supports GNU longname (L)', () => {
    const long = 'package/' + 'd/'.repeat(80) + 'f.js';
    const m = readTarGz(
      gz(tarEntry({ name: '././@LongLink', typeflag: 'L', data: long + '\0' }), tarEntry({ name: 'package/short', data: 'L!' })),
      new Set(['d/'.repeat(80) + 'f.js']),
    );
    expect(m.size).toBe(1);
  });
  it('supports pax path override and ignores pax global headers', () => {
    const long = 'package/' + 'e/'.repeat(80) + 'g.js';
    const m = readTarGz(
      gz(
        tarEntry({ name: 'pax_global_header', typeflag: 'g', data: paxRecord('path', 'package/evil.js') }),
        tarEntry({ name: 'PaxHeader/x', typeflag: 'x', data: paxRecord('path', long) }),
        tarEntry({ name: 'package/trunc', data: 'P' }),
        tarEntry({ name: 'package/evil.js', data: 'real' }),
      ),
      new Set(['e/'.repeat(80) + 'g.js', 'evil.js', 'trunc']),
    );
    expect([...m.keys()].sort()).toEqual(['e/'.repeat(80) + 'g.js', 'evil.js']);
    expect(text(m, 'evil.js')).toBe('real');
  });
  it('skips GNU longlink (K) and applies pax size to the next entry', () => {
    const m = readTarGz(
      gz(
        tarEntry({ name: '././@LongLink', typeflag: 'K', data: 'target\0' }),
        tarEntry({ name: 'PaxHeader/x', typeflag: 'x', data: paxRecord('size', '3') }),
        tarEntry({ name: 'package/a', data: 'abc', declaredSize: 0 }),
        tarEntry({ name: 'package/b', data: 'z' }),
      ),
      new Set(['a', 'b']),
    );
    expect(text(m, 'a')).toBe('abc');
    expect(text(m, 'b')).toBe('z');
  });
  it('never returns unsafe paths even when wanted', () => {
    const extra: RawEntry[] = [
      { name: 'package/../x', data: '1' },
      { name: '/abs', data: '2' },
      { name: 'package/../../y', data: '3' },
      { name: 'package/s', typeflag: '2', linkname: '/etc/passwd' },
      { name: 'package/h', typeflag: '1', linkname: 'package/ok' },
      { name: 'package/dev', typeflag: '3' },
      { name: 'package/dir/', typeflag: '5' },
      { name: 'package/sp\u00e9cial', data: '4' },
      { name: 'package/ctl\x01', data: '5' },
      { name: 'package/back\\slash', data: '6' },
      { name: 'package', data: '7' },
      { name: 'package/', data: '8' },
    ];
    const wanted = new Set(['x', '/abs', 'y', 's', 'h', 'dev', 'dir', 'dir/', 'ok', '../x', '../../y', 'sp\u00e9cial', 'ctl\x01', 'back\\slash', '', 'abs']);
    const m = readTarGz(writeTarGz({ ok: 'fine' }, { extraEntries: extra }), wanted);
    expect([...m.keys()]).toEqual(['ok']);
  });
  it('drops a pax path containing NUL', () => {
    const m = readTarGz(
      gz(tarEntry({ name: 'x', typeflag: 'x', data: paxRecord('path', 'package/a\0b') }), tarEntry({ name: 'package/q', data: 'v' })),
      new Set(['a', 'a\0b', 'q']),
    );
    expect(m.size).toBe(0);
  });
  it('last duplicate wins; a later non-file entry removes the file', () => {
    const dup = readTarGz(writeTarGz({}, { extraEntries: [{ name: 'package/a', data: 'one' }, { name: 'package/a', data: 'two' }] }), new Set(['a']));
    expect(text(dup, 'a')).toBe('two');
    const sym = readTarGz(
      writeTarGz({}, { extraEntries: [{ name: 'package/a', data: 'one' }, { name: 'package/a', typeflag: '2', linkname: 'b' }] }),
      new Set(['a']),
    );
    expect(sym.size).toBe(0);
  });
  it('rejects a declared 2 GiB entry before reading it', () => {
    const gzb = gz(tarEntry({ name: 'package/big', declaredSize: 2 * 1024 ** 3, data: 'x' }));
    expect(() => readTarGz(gzb, new Set(['big']))).toThrow(TarError);
  });
  it('rejects a GNU base-256 size over the limit', () => {
    const f = new Uint8Array(12);
    f[0] = 0x80;
    f[7] = 0x7f; // huge
    f[11] = 0xff;
    expect(() => readTarGz(gz(tarEntry({ name: 'package/big', rawSizeField: f })), new Set(['big']))).toThrow(TarError);
    const small = new Uint8Array(12);
    small[0] = 0x80;
    small[11] = 3;
    const m = readTarGz(gz(tarEntry({ name: 'package/s', rawSizeField: small, data: 'abc' })), new Set(['s']));
    expect(text(m, 's')).toBe('abc');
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
  it('rejects truncated gzip, non-gzip, bad checksum and truncated entry data', () => {
    const g = writeTarGz({ a: 'x'.repeat(2000) });
    expect(() => readTarGz(g.subarray(0, g.length - 20), new Set(['a']))).toThrow(TarError);
    expect(() => readTarGz(new TextEncoder().encode('not gzip'), new Set(['a']))).toThrow(TarError);
    expect(() => readTarGz(gz(tarEntry({ name: 'package/a', data: 'x', badChecksum: true })), new Set(['a']))).toThrow(TarError);
    const cut = tarEntry({ name: 'package/a', data: 'x'.repeat(2000) }).subarray(0, 1000);
    expect(() => readTarGz(new Uint8Array(gzipSync(cut)), new Set(['a']))).toThrow(TarError);
  });
  it('rejects a non-octal size field', () => {
    const f = new TextEncoder().encode('zzzzzzzzzzz\0');
    expect(() => readTarGz(gz(tarEntry({ name: 'package/a', rawSizeField: f })), new Set(['a']))).toThrow(TarError);
  });
  it('stops at two zero blocks and accepts missing terminator; empty archive is empty', () => {
    const body = tarEntry({ name: 'package/a', data: 'x' });
    const noEnd = new Uint8Array(gzipSync(body));
    expect(text(readTarGz(noEnd, new Set(['a'])), 'a')).toBe('x');
    const trailing = new Uint8Array(gzipSync(concat([body, new Uint8Array(1024), tarEntry({ name: 'package/b', data: 'y' })])));
    expect([...readTarGz(trailing, new Set(['a', 'b'])).keys()]).toEqual(['a']);
    expect(readTarGz(new Uint8Array(gzipSync(new Uint8Array(0))), new Set(['a'])).size).toBe(0);
  });
});
