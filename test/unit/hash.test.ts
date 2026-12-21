import { describe, expect, it } from 'vitest';
import { canonicalJson, normalizeEol, sha256Hex } from '../../src/core/canonical.js';
import { computeFingerprint, extractInstallScripts } from '../../src/core/hash.js';
import { SEVERITY, UsageError } from '../../src/core/model.js';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('extractInstallScripts', () => {
  it('keeps only install-time scripts', () => {
    expect(extractInstallScripts({ scripts: { postinstall: 'node x.js', test: 'jest' } })).toEqual({
      postinstall: 'node x.js',
    });
  });

  it('adds implicit node-gyp install for gypfile', () => {
    expect(extractInstallScripts({ gypfile: true })).toEqual({ install: 'node-gyp rebuild' });
    expect(extractInstallScripts({}, true)).toEqual({ install: 'node-gyp rebuild' });
  });

  it('does not add implicit install when install or preinstall exists', () => {
    expect(extractInstallScripts({ gypfile: true, scripts: { install: 'a' } })).toEqual({ install: 'a' });
    expect(extractInstallScripts({ gypfile: true, scripts: { preinstall: 'b' } })).toEqual({ preinstall: 'b' });
  });

  it('treats empty-string scripts as absent, as npm does (falsy check)', () => {
    expect(extractInstallScripts({ scripts: { postinstall: '' } })).toEqual({});
    expect(extractInstallScripts({ scripts: { install: '' } }, true)).toEqual({ install: 'node-gyp rebuild' });
    expect(extractInstallScripts({ gypfile: true, scripts: { preinstall: '', install: '' } })).toEqual({ install: 'node-gyp rebuild' });
    expect(extractInstallScripts({ scripts: { install: ' ' } }, true)).toEqual({ install: ' ' });
  });
});

describe('canonical', () => {
  it('sorts keys and omits whitespace', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });
  it('omits undefined object values but throws on non-JSON values', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(() => canonicalJson([undefined])).toThrow();
    expect(() => canonicalJson({ a: () => 1 })).toThrow();
    expect(() => canonicalJson({ a: 1n })).toThrow();
    expect(() => canonicalJson(NaN)).toThrow();
  });
  it('normalizes EOL and hashes', () => {
    expect(normalizeEol('a\r\nb\rc\n')).toBe('a\nb\nc\n');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex(utf8('abc'))).toBe(sha256Hex('abc'));
  });
});

describe('computeFingerprint', () => {
  it('is stable across key order', () => {
    const a = computeFingerprint({ preinstall: 'a', install: 'b' }, { 'x.js': utf8('1'), 'y.js': utf8('2') }, false);
    const b = computeFingerprint({ install: 'b', preinstall: 'a' }, { 'y.js': utf8('2'), 'x.js': utf8('1') }, false);
    expect(a.digest).toBe(b.digest);
  });
  it('is stable across CRLF in script text and stores normalized text', () => {
    const a = computeFingerprint({ postinstall: 'node x.js\r\n' }, {}, false);
    const b = computeFingerprint({ postinstall: 'node x.js\n' }, {}, false);
    expect(a.digest).toBe(b.digest);
    expect(a.scripts.postinstall).toBe('node x.js\n');
  });
  it('is stable across windows path separators and stores posix keys', () => {
    const a = computeFingerprint({}, { 'lib\\x.js': utf8('1') }, false);
    const b = computeFingerprint({}, { 'lib/x.js': utf8('1') }, false);
    expect(a.digest).toBe(b.digest);
    expect(Object.keys(a.launched)).toEqual(['lib/x.js']);
  });
  it('changes with file content and marks missing files', () => {
    const a = computeFingerprint({}, { 'a.js': utf8('1') }, false);
    const b = computeFingerprint({}, { 'a.js': utf8('2') }, false);
    expect(a.digest).not.toBe(b.digest);
    const m = computeFingerprint({}, { 'a.js': undefined }, false);
    expect(m.launched['a.js']).toBe('missing');
  });
  it('hashes file bytes raw', () => {
    const a = computeFingerprint({}, { 'a.js': utf8('x\r\n') }, false);
    const b = computeFingerprint({}, { 'a.js': utf8('x\n') }, false);
    expect(a.digest).not.toBe(b.digest);
  });
  it('changes with opaque flag alone', () => {
    expect(computeFingerprint({}, {}, true).digest).not.toBe(computeFingerprint({}, {}, false).digest);
  });
  it('does not drop a launched file named __proto__', () => {
    const a = computeFingerprint({}, Object.fromEntries([['__proto__', utf8('1')]]), false);
    const b = computeFingerprint({}, Object.fromEntries([['__proto__', utf8('2')]]), false);
    expect(Object.keys(a.launched)).toEqual(['__proto__']);
    expect(a.digest).not.toBe(b.digest);
  });
  it('throws when two keys normalize to the same path', () => {
    expect(() => computeFingerprint({}, { 'a\\x.js': utf8('1'), 'a/x.js': utf8('2') }, false)).toThrow(
      'duplicate launched path after normalization: a/x.js',
    );
  });
  it('has a stable golden digest', () => {
    const fp = computeFingerprint({ postinstall: 'node setup.js' }, { 'setup.js': utf8('x') }, false);
    expect(fp.hashVersion).toBe(1);
    expect(fp.digest).toBe('37f17509a72098a1366283facd1756073d111feb1879e1d8d335b1f64513b077');
  });
});

describe('model', () => {
  it('exposes severities and UsageError', () => {
    expect(SEVERITY.NEW_SCRIPTED).toBe('high');
    expect(SEVERITY.PENDING).toBe('warn');
    expect(SEVERITY.STALE_PIN).toBe('info');
    expect(new UsageError('x')).toBeInstanceOf(Error);
  });
});
