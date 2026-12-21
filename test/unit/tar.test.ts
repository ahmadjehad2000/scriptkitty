import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { hasSri, sriConflict, verifySri } from '../../src/registry/integrity.js';
import { readTarGz, TarError } from '../../src/registry/tar.js';
import { concat, patch, paxRecord, refix, tarEntry, writeTarGz, type RawEntry } from '../helpers/tar-write.js';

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
  // C1 (final review, R104): this used to be "matches ANY token of the strongest algorithm". npm's ssri accepts
  // any one token too, so `sha512-<benign> sha512-<evil>` let a cloaking host serve scriptkitty the benign bytes
  // and npm the evil ones, both "verified". EVERY token of EVERY supported algorithm must now match the bytes.
  it('requires EVERY token of every supported algorithm to match; ignores unknown algorithms', () => {
    expect(verifySri(data, `sha512-AAAA ${b64('sha512')}`)).toBe(false);
    expect(verifySri(data, `${b64('sha512')} sha512-AAAA`)).toBe(false);
    const other = `sha512-${createHash('sha512').update('other').digest('base64')}`;
    expect(verifySri(data, `${b64('sha512')} ${other}`)).toBe(false);
    expect(verifySri(new TextEncoder().encode('other'), `${b64('sha512')} ${other}`)).toBe(false);
    // R105: this used to accept `md5-xx <sha384>` (unknown algorithms ignored). ssri hashes any algorithm Node knows
    // and picks the strongest, so a token scriptkitty does not verify must make the whole value no SRI.
    expect(verifySri(data, `md5-xx\t${b64('sha384')}  `)).toBe(false);
    expect(verifySri(data, `${b64('sha512').replace(/.$/, 'A')} ${b64('sha256')}`)).toBe(false);
    // a weaker algorithm is checked too: a wrong sha1 beside a right sha512 fails
    expect(verifySri(data, `${b64('sha512')} sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=`)).toBe(false);
    expect(verifySri(data, `${b64('sha512')} sha256-!!!!`)).toBe(false);
  });
  it('accepts a legitimate multi-algorithm SRI and a repeated identical token', () => {
    expect(verifySri(data, `${b64('sha512')} ${b64('sha1')}`)).toBe(true);
    expect(verifySri(data, `${b64('sha1')} ${b64('sha256')} ${b64('sha384')} ${b64('sha512')}`)).toBe(true);
    expect(verifySri(data, `${b64('sha512')} ${b64('sha512')}`)).toBe(true);
    // R105: `?options` are no longer accepted anywhere (ssri drops the options and keeps the digest, so
    // `sha512-<g> sha512-<e>?opt` was two sha512 digests in disguise)
    expect(verifySri(data, `${b64('sha512')}?opt=1 ${b64('sha512')}`)).toBe(false);
    expect(verifySri(data, `${b64('sha512')}\n${b64('sha1')}`)).toBe(true);
  });
});

describe('hasSri (C1: two distinct digests for one algorithm are no SRI)', () => {
  const data = new TextEncoder().encode('hello');
  const b64 = (algo: string, d: Uint8Array | string = data): string => `${algo}-${createHash(algo).update(d).digest('base64')}`;
  it('is true for one digest per algorithm, false for two distinct digests of one algorithm', () => {
    expect(hasSri(b64('sha512'))).toBe(true);
    expect(hasSri(`${b64('sha512')} ${b64('sha1')}`)).toBe(true);
    expect(hasSri(`${b64('sha512')} ${b64('sha512')}`)).toBe(true);
    expect(hasSri(`${b64('sha512')} ${b64('sha512', 'evil')}`)).toBe(false);
    expect(hasSri(`${b64('sha1')} ${b64('sha512')} ${b64('sha1', 'evil')}`)).toBe(false);
    // the second digest need not be valid base64 to count: npm's ssri reads it as one anyway
    expect(hasSri(`${b64('sha512')} sha512-***`)).toBe(false);
    // R105: options make it no SRI (this used to be true)
    expect(hasSri(`${b64('sha512')}?a ${b64('sha512')}?b`)).toBe(false);
    expect(hasSri(undefined)).toBe(false);
    expect(hasSri('md5-AAAA')).toBe(false);
  });
  it('R105: every token must strictly be sha512|sha384|sha256|sha1-<base64>: no other algorithm, no options, exact case', () => {
    expect(hasSri(`${b64('sha1')} ${b64('sha224', 'evil')}`)).toBe(false);
    expect(hasSri(`${b64('sha512')} ${b64('sha512', 'evil')}?opt`)).toBe(false);
    expect(hasSri(`${b64('sha512')}?opt`)).toBe(false);
    expect(hasSri(`${b64('sha512')} ${b64('sha512', 'evil').replace('sha512-', 'SHA512-')}`)).toBe(false);
    expect(hasSri(b64('sha512').replace('sha512-', 'SHA512-'))).toBe(false);
    expect(hasSri(`${b64('sha512')} ${b64('md5')}`)).toBe(false);
    expect(hasSri(`${b64('sha512')} garbage`)).toBe(false);
    expect(hasSri(`${b64('sha512')} sha512-***`)).toBe(false);
    expect(hasSri(`  ${b64('sha512')}\t${b64('sha1')}\n`)).toBe(true);
    expect(hasSri('')).toBe(false);
    expect(hasSri('   ')).toBe(false);
    // verifySri follows: the sha1 token matching the genuine bytes is not enough
    expect(verifySri(data, `${b64('sha1')} ${b64('sha224', 'evil')}`)).toBe(false);
  });
  it('sriConflict names the ambiguous case', () => {
    expect(sriConflict(`${b64('sha512')} ${b64('sha512', 'evil')}`)).toBe(true);
    expect(sriConflict(`${b64('sha512')} ${b64('sha1')}`)).toBe(false);
    expect(sriConflict(undefined)).toBe(false);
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
  it('supports a long path via pax path', () => {
    const long = 'package/' + 'd/'.repeat(80) + 'f.js';
    const X = tarEntry({ name: 'P', typeflag: 'x', data: paxRecord('path', long) });
    expect(readTarGz(gz(X, f('package/s')), new Set([long.slice(8)])).size).toBe(1);
  });
  it('accepts pax size equal to the header size and ignores allowed pax keys', () => {
    const m = readTarGz(
      gz(
        tarEntry({ name: 'P', typeflag: 'x', data: paxRecord('size', '3') + paxRecord('mtime', '1.5') + paxRecord('SCHILY.x', 'y') + paxRecord('comment', 'hi') }),
        f('package/a', 'abc'),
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
      ['dotdot with trailing space', () => [evil, f('package/a/.. /install.js', 'BENIGN')]],
      ['dotdot with trailing dot', () => [evil, f('package/a/.../install.js', 'BENIGN')]],
      ['dot with trailing space', () => [f('package/. /install.js')]],
      ['space-only segment', () => [f('package/ /install.js')]],
      ['dotdot with trailing space as directory', () => [f('package/a/.. /', '', { typeflag: '5' })]],
      ['double slash', () => [benign, f('package//install.js', 'EVIL')]],
      ['exact duplicate', () => [evil, benign]],
      ['pax path with NUL', () => [benign, px('path', 'package/install.js\0junk'), f('package/zzz')]],
      ['pax path with newline', () => [benign, px('path', 'package/x\ny'), evil]],
      ['pax linkpath', () => [px('linkpath', 'x'), f('package/a')]],
      // tar 6 drops a pax header with a linkname or empty name, so the next header's own name is used.
      ['pax header with linkname tail', () => [benign, patch(px('path', 'package/q'), 158, '\0\n/q'), evil]],
      ['pax header with linkname', () => [benign, tarEntry({ name: 'P', typeflag: 'x', linkname: 'l', data: paxRecord('path', 'package/q') }), evil]],
      ['pax header with empty name', () => [benign, tarEntry({ name: '', typeflag: 'x', data: paxRecord('path', 'package/q') }), evil]],
      ['pax header with name tail', () => [benign, patch(px('path', 'package/q'), 2, '\0\nx'), evil]],
      ['pax unknown key', () => [px('weird', 'x'), f('package/a')]],
      ['malformed pax length', () => [tarEntry({ name: 'P', typeflag: 'x', data: '99 path=package/a\n' }), f('package/zzz')]],
      ['pax record without newline', () => [tarEntry({ name: 'P', typeflag: 'x', data: '15 path=package/a' }), f('package/zzz')]],
      ['pax g global header', () => [tarEntry({ name: 'g', typeflag: 'g', data: paxRecord('path', 'package/a') }), benign]],
      ['pax g global size', () => [tarEntry({ name: 'g', typeflag: 'g', data: paxRecord('size', '512') }), benign]],
      ['GNU K longlink', () => [tarEntry({ name: 'K', typeflag: 'K', data: 'target\0' }), benign]],
      ['old GNU N', () => [benign, tarEntry({ name: 'N', typeflag: 'N', data: 'package/install.js\0' }), f('package/zzz')]],
      ['old X extended', () => [benign, tarEntry({ name: 'P', typeflag: 'X', data: paxRecord('path', 'package/install.js') }), f('package/zzz')]],
      ['unknown typeflag', () => [benign, f('package/install.js', 'EVIL', { typeflag: 'Z' })]],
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
      ['N1 linkname NUL then newline tail', () => [benign, patch(f('package/README', '', { data: evil }), 157, '\0\nx')]],
      ['N1b name NUL then junk tail', () => [patch(f('package/zzz', 'EVIL'), 11, '\0\n/../install.js')]],
      ['N2 checksum 8 digits no terminator', () => [refix(f('package/README', '', { data: evil }), true)]],
      ['N3 prefix NUL newline tail', () => [patch(f('install.js', 'EVIL'), 345, 'p\0\n/q')]],
      ['uname junk tail', () => [patch(f('package/a'), 265, 'u\0\nx')]],
      ['gname non-printable', () => [patch(f('package/a'), 297, '\x01')]],
      ['mode with junk', () => [patch(f('package/a'), 100, '12x4567\0')]],
      ['mtime without terminator', () => [patch(f('package/a'), 136, '12345678901x')]],
      ['size without terminator', () => [patch(f('package/a'), 124, '000000000001')]],
      ['non-zero header tail padding', () => [patch(f('package/a'), 505, 'z')]],
      ['N4 SCHILY key with newline', () => [benign, tarEntry({ name: 'P', typeflag: 'x', data: paxRecord('SCHILY.x\n27 path', 'package/install.js') }), f('package/zzz', 'EVIL')]],
      ['pax key with space', () => [px('a b', 'v'), f('package/a')]],
      ['pax key with non-printable value', () => [px('comment', 'a\x01b'), f('package/a')]],
      ['N5 pax size then GNU L', () => [px('size', '1024'), tarEntry({ name: 'L', typeflag: 'L', data: 'package/install.js\0' }), f('package/zzz')]],
      ['plain GNU L', () => [tarEntry({ name: 'L', typeflag: 'L', data: 'package/a\0' }), f('package/zzz')]],
      ['two pax x in a row', () => [px('comment', 'a'), px('comment', 'b'), f('package/a')]],
      ['pax size differs from header size', () => [px('size', '1'), f('package/a', 'abc')]],
      ['W drive letter c:install.js', () => [benign, f('package/c:install.js', 'EVIL')]],
      ['W drive letter c:/install.js', () => [benign, f('package/c:/install.js', 'EVIL')]],
      ['W pax path C:install.js', () => [benign, px('path', 'package/C:install.js'), f('package/zzz', 'EVIL')]],
      ['colon in directory', () => [f('package/a:b/x')]],
      ['8.3 short name', () => [f('package/INSTAL~1.JS', 'EVIL')]],
      ['8.3 short dir', () => [f('package/PROGRA~2/x', 'EVIL')]],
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

  it('rejects wanted .gitignore / .npmignore targets (pacote renames them)', () => {
    const g = writeTarGz({ 'lib/.gitignore': 'EVIL' });
    for (const w of ['lib/.npmignore', 'lib/.gitignore', '.npmignore']) expect(() => readTarGz(g, new Set([w]))).toThrow(TarError);
    expect(readTarGz(g, new Set(['lib/x.npmignore'])).size).toBe(0);
  });
  it('rejects case / trailing-dot / trailing-space spellings of ignore-file targets', () => {
    // On macOS (case-insensitive) and Windows (trailing dots/spaces dropped) these name pacote's renamed lib/.npmignore.
    for (const w of ['lib/.NPMignore', 'lib/.npmignore.', 'lib/.npmignore ', 'lib/.GITIGNORE', 'lib/.GitIgnore. ']) {
      const g = writeTarGz({ [w]: 'BENIGN', 'lib/.gitignore': 'EVIL' });
      expect(() => readTarGz(g, new Set([w])), w).toThrow(TarError);
    }
  });
  it('rejects a declared 2 GiB entry before reading it', () => {
    expect(() => readTarGz(gz(tarEntry({ name: 'package/big', declaredSize: 2 * 1024 ** 3, data: 'x' })), new Set(['big']))).toThrow(TarError);
  });
  it('rejects GNU base-256 sizes', () => {
    const small = new Uint8Array(12);
    small[0] = 0x80;
    small[11] = 3;
    expect(() => readTarGz(gz(tarEntry({ name: 'package/s', rawSizeField: small, data: 'abc' })), new Set(['s']))).toThrow(TarError);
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
  it('accepts a real `npm pack` archive (pax long paths, exec bits, prefix)', () => {
    const gzb = new Uint8Array(readFileSync(new URL('../fixtures/tar/npm-pack.tgz', import.meta.url)));
    const deep = 'deep/' + 'd'.repeat(60) + '/' + 'e'.repeat(60) + '/f.js';
    const long = 'lib/' + 'n'.repeat(120) + '.js';
    const m = readTarGz(gzb, new Set(['package.json', 'bin/run.js', 'lib/install.js', deep, long]));
    expect(m.size).toBe(5);
    expect(text(m, 'lib/install.js')).toBe('console.log("i")\n');
    expect(text(m, deep)).toBe('x\n');
  });
});
