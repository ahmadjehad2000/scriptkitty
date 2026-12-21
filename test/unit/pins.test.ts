import { describe, expect, it } from 'vitest';
import { UsageError } from '../../src/core/model.js';
import type { Analyzed, ResolvedPackage, ScriptFingerprint } from '../../src/core/model.js';
import {
  PIN_FILENAME,
  PinFileError,
  addPin,
  emptyPins,
  hasPin,
  isDigestPinned,
  isSourcePinned,
  parsePins,
  revokePins,
  serializePins,
} from '../../src/core/pins.js';

const D1 = 'a'.repeat(64);
const D2 = 'b'.repeat(64);
const NOW = new Date('2026-12-21T10:00:00.000Z');

const pkg = (over: Partial<ResolvedPackage> = {}): ResolvedPackage => ({
  name: '@kitty-fixture/a',
  version: '1.0.0',
  source: 'registry',
  hasInstallScript: true,
  lockfile: 'package-lock.json',
  ...over,
});
const fp = (digest: string, opaque = false): ScriptFingerprint => ({
  hashVersion: 1,
  scripts: { postinstall: 'node x.js' },
  launched: {},
  opaque,
  digest,
});
const analyzed = (p: ResolvedPackage, f?: ScriptFingerprint): Analyzed => ({
  pkg: p,
  scripted: true,
  ...(f ? { fp: f } : {}),
});

describe('pins', () => {
  it('has the filename constant and an empty file', () => {
    expect(PIN_FILENAME).toBe('scriptkitty.lock.json');
    expect(serializePins(emptyPins())).toBe('{\n  "registry": {},\n  "sources": {},\n  "version": 1\n}\n');
  });

  it('serializes byte-stably regardless of insertion order and round-trips', () => {
    let a = addPin(emptyPins(), analyzed(pkg({ name: 'zeta' }), fp(D2)), NOW);
    a = addPin(a, analyzed(pkg({ name: '10' }), fp(D1)), NOW);
    a = addPin(a, analyzed(pkg({ name: 'alpha', source: 'git', commit: 'c0ffee'.padEnd(40,'0') })), NOW);
    let b = addPin(emptyPins(), analyzed(pkg({ name: 'alpha', source: 'git', commit: 'c0ffee'.padEnd(40,'0') })), NOW);
    b = addPin(b, analyzed(pkg({ name: '10' }), fp(D1)), NOW);
    b = addPin(b, analyzed(pkg({ name: 'zeta' }), fp(D2)), NOW);
    const s = serializePins(a);
    expect(serializePins(b)).toBe(s);
    expect(s.endsWith('}\n')).toBe(true);
    expect(s.indexOf('"10"')).toBeLessThan(s.indexOf('"zeta"'));
    expect(serializePins(parsePins(s))).toBe(s);
    expect(parsePins(s)).toEqual(a);
  });

  it('sorts entries by approvedAt then digest', () => {
    let p = addPin(emptyPins(), analyzed(pkg(), fp(D2)), new Date('2026-01-02T00:00:00.000Z'));
    p = addPin(p, analyzed(pkg(), fp(D1)), new Date('2026-01-02T00:00:00.000Z'));
    p = addPin(p, analyzed(pkg(), fp('c'.repeat(64))), new Date('2026-01-01T00:00:00.000Z'));
    const back = parsePins(serializePins(p));
    expect(back.registry['@kitty-fixture/a']!.map((e) => e.digest)).toEqual(['c'.repeat(64), D1, D2]);
  });

  it('adding the same digest twice is a no-op; a second digest appends; input is not mutated', () => {
    const p0 = emptyPins();
    const p1 = addPin(p0, analyzed(pkg(), fp(D1)), NOW);
    expect(serializePins(p0)).toBe(serializePins(emptyPins()));
    const p2 = addPin(p1, analyzed(pkg({ version: '1.0.1' }), fp(D1)), new Date('2027-01-01T00:00:00.000Z'));
    expect(serializePins(p2)).toBe(serializePins(p1));
    const p3 = addPin(p2, analyzed(pkg({ version: '1.1.0' }), fp(D2)), NOW, 'reviewed');
    expect(p3.registry['@kitty-fixture/a']).toHaveLength(2);
    expect(p1.registry['@kitty-fixture/a']).toHaveLength(1);
    expect(isDigestPinned(p3, '@kitty-fixture/a', D2)).toBe(true);
    expect(isDigestPinned(p3, '@kitty-fixture/a', 'c'.repeat(64))).toBe(false);
    expect(isDigestPinned(p3, 'other', D1)).toBe(false);
    expect(hasPin(p3, '@kitty-fixture/a')).toBe(true);
    expect(hasPin(p3, 'other')).toBe(false);
    const e = p3.registry['@kitty-fixture/a']!.find((x) => x.digest === D2)!;
    expect(e).toEqual({ digest: D2, firstVersion: '1.1.0', approvedAt: NOW.toISOString(), note: 'reviewed' });
  });

  it('stores opaque only when the fingerprint is opaque', () => {
    const p = addPin(emptyPins(), analyzed(pkg(), fp(D1, true)), NOW);
    expect(p.registry['@kitty-fixture/a']![0]!.opaque).toBe(true);
    const q = addPin(emptyPins(), analyzed(pkg(), fp(D1)), NOW);
    expect('opaque' in q.registry['@kitty-fixture/a']![0]!).toBe(false);
  });

  it('registry pin without fingerprint is a UsageError', () => {
    expect(() => addPin(emptyPins(), analyzed(pkg()), NOW)).toThrow(UsageError);
    expect(() => addPin(emptyPins(), analyzed(pkg()), NOW)).toThrow(
      'cannot pin "@kitty-fixture/a@1.0.0": no fingerprint',
    );
  });

  it('quotes the version in no-fingerprint and no-ref errors', () => {
    const evil = '1.0.0\n::error::x';
    const msg = (fn: () => unknown): string => {
      try {
        fn();
      } catch (e) {
        return (e as Error).message;
      }
      return '';
    };
    const m1 = msg(() => addPin(emptyPins(), analyzed(pkg({ version: evil })), NOW));
    expect(m1).toContain('no fingerprint');
    expect(m1).not.toContain('\n');
    expect(m1).toContain('\\n::error::x');
    const m2 = msg(() => addPin(emptyPins(), analyzed(pkg({ source: 'git', version: evil })), NOW));
    expect(m2).toContain('mutable git ref cannot be pinned');
    expect(m2).not.toContain('\n');
    const m3 = msg(() => addPin(emptyPins(), analyzed(pkg({ source: 'tarball', version: evil, resolved: 'a\nb' })), NOW));
    expect(m3).toContain('ref contains control characters');
    expect(m3).not.toContain('\n');
    const m4 = msg(() => addPin(emptyPins(), analyzed(pkg({ source: 'tarball', version: evil, resolved: 'a'.repeat(2001) })), NOW));
    expect(m4).toContain('longer than');
    expect(m4).not.toContain('\n');
  });

  it('refuses to pin a git dep without a full commit, and never matches one', () => {
    const g = pkg({ name: '@kitty-fixture/g', source: 'git' });
    expect(() => addPin(emptyPins(), analyzed(g), NOW)).toThrow(/mutable git ref cannot be pinned: "@kitty-fixture\/g@/);
    expect(() => addPin(emptyPins(), analyzed({ ...g, commit: 'abc123' }), NOW)).toThrow(UsageError);
    const p = addPin(emptyPins(), analyzed({ ...g, commit: 'a'.repeat(40) }), NOW);
    expect(isSourcePinned(p, g)).toBe(false);
    expect(isSourcePinned(p, { ...g, commit: 'abc123' })).toBe(false);
    expect(isSourcePinned(p, { ...g, commit: 'a'.repeat(40) })).toBe(true);
  });

  it('rejects bad notes', () => {
    const a = analyzed(pkg(), fp(D1));
    expect(() => addPin(emptyPins(), a, NOW, 'x'.repeat(501))).toThrow(UsageError);
    expect(() => addPin(emptyPins(), a, NOW, 'bad\nnote')).toThrow(UsageError);
    expect(() => addPin(emptyPins(), a, NOW, 'bad\u0000')).toThrow(UsageError);
    expect(() => addPin(emptyPins(), a, NOW, 'x'.repeat(500))).not.toThrow();
  });

  it('R105/N2: a note (or any pinned text) the strict parser would refuse is refused when pinning; what is written reads back', () => {
    const a = analyzed(pkg(), fp(D1));
    for (const bad of ['x\uFFFDy', 'lone \uD800 high', 'lone \uDC00 low']) {
      expect(() => addPin(emptyPins(), a, NOW, bad), JSON.stringify(bad)).toThrow(UsageError);
      expect(() => addPin(emptyPins(), analyzed(pkg({ version: `1.0.0-${bad}` }), fp(D1)), NOW), JSON.stringify(bad)).toThrow(UsageError);
    }
    // a written note with U+FFFD, raw or escaped, is refused by the parser too
    const ok = serializePins(addPin(emptyPins(), a, NOW, 'fine 🐱 note'));
    expect(parsePins(ok).registry[pkg().name]![0]!.note).toBe('fine 🐱 note');
    expect(() => parsePins(ok.replace('fine', '\uFFFD'))).toThrow(PinFileError);
    expect(() => parsePins(ok.replace('fine', '\\ufffd'))).toThrow(PinFileError);
  });

  it('addPin rejects control chars and oversize in name, version and ref', () => {
    expect(() => addPin(emptyPins(), analyzed(pkg({ name: 'a\nb' }), fp(D1)), NOW)).toThrow(UsageError);
    expect(() => addPin(emptyPins(), analyzed(pkg({ name: 'n'.repeat(215) }), fp(D1)), NOW)).toThrow(UsageError);
    expect(() => addPin(emptyPins(), analyzed(pkg({ version: '1\n2' }), fp(D1)), NOW)).toThrow(UsageError);
    expect(() => addPin(emptyPins(), analyzed(pkg({ version: '1'.repeat(201) }), fp(D1)), NOW)).toThrow(UsageError);
    const g = pkg({ source: 'tarball' });
    expect(() => addPin(emptyPins(), analyzed({ ...g, resolved: 'a\nb' }), NOW)).toThrow(UsageError);
    expect(() => addPin(emptyPins(), analyzed({ ...g, resolved: 'a'.repeat(2001) }), NOW)).toThrow(UsageError);
  });

  it('source pins match only the exact ref and source', () => {
    const g = pkg({ name: '@kitty-fixture/g', source: 'git', commit: 'abc123'.padEnd(40,'0'), resolved: 'git+https://x/y.git' });
    const p = addPin(emptyPins(), analyzed(g), NOW);
    expect(p.sources['@kitty-fixture/g']).toEqual({ source: 'git', ref: 'abc123'.padEnd(40,'0') });
    expect(isSourcePinned(p, g)).toBe(true);
    expect(isSourcePinned(p, { ...g, commit: 'abc124'.padEnd(40,'0') })).toBe(false);
    expect(isSourcePinned(p, { ...g, source: 'tarball' })).toBe(false);
    expect(isSourcePinned(p, { ...g, name: '@kitty-fixture/h' })).toBe(false);
    expect(hasPin(p, '@kitty-fixture/g')).toBe(true);
  });

  it('source ref falls back to integrity then resolved; none is a UsageError', () => {
    const t = pkg({ source: 'tarball', integrity: 'sha512-xx', resolved: 'https://x/t.tgz' });
    expect(addPin(emptyPins(), analyzed(t), NOW).sources[t.name]!.ref).toBe('sha512-xx');
    const r = pkg({ source: 'tarball', resolved: 'https://x/t.tgz' });
    expect(addPin(emptyPins(), analyzed(r), NOW).sources[r.name]!.ref).toBe('https://x/t.tgz');
    expect(() => addPin(emptyPins(), analyzed(pkg({ source: 'file' })), NOW)).toThrow(UsageError);
  });

  it('R58: a source pin binds the content id (Berry cacheKey/checksum) as well as the ref', () => {
    const t = pkg({ source: 'tarball', resolved: 'https://cdn.invalid/t.tgz', contentId: '10c0/aaaa' });
    const p = addPin(emptyPins(), analyzed(t), NOW);
    expect(p.sources[t.name]).toEqual({ source: 'tarball', ref: 'https://cdn.invalid/t.tgz', contentId: '10c0/aaaa' });
    expect(isSourcePinned(p, t)).toBe(true);
    // same URL, other content (the checksum Yarn verifies against): not pinned
    expect(isSourcePinned(p, { ...t, contentId: '10c0/bbbb' })).toBe(false);
    expect(isSourcePinned(p, { ...t, contentId: '10c1/aaaa' })).toBe(false);
    const plain = { ...t };
    delete plain.contentId;
    expect(isSourcePinned(p, plain)).toBe(false);
    // a pin made without a content id does not cover an entry that has one
    const old = addPin(emptyPins(), analyzed(plain), NOW);
    expect(old.sources[t.name]).toEqual({ source: 'tarball', ref: 'https://cdn.invalid/t.tgz' });
    expect(isSourcePinned(old, plain)).toBe(true);
    expect(isSourcePinned(old, t)).toBe(false);
    // git and patch (file) entries too
    const g = pkg({ source: 'git', commit: 'c'.repeat(40), contentId: '10c0/cccc' });
    const gp = addPin(emptyPins(), analyzed(g), NOW);
    expect(isSourcePinned(gp, g)).toBe(true);
    expect(isSourcePinned(gp, { ...g, contentId: '10c0/dddd' })).toBe(false);
    const f = pkg({ source: 'file', resolved: '@kitty-fixture/a@patch:x', contentId: '10c0/eeee' });
    expect(isSourcePinned(addPin(emptyPins(), analyzed(f), NOW), { ...f, contentId: '10c0/ffff' })).toBe(false);
    // round trip through the pin file
    const text = serializePins(p);
    expect(text).toContain('"contentId": "10c0/aaaa"');
    expect(parsePins(text)).toEqual(p);
    expect(serializePins(parsePins(text))).toBe(text);
  });

  it('a new commit for the same git dep overwrites the source pin via addPin', () => {
    const g = pkg({ source: 'git', commit: 'a'.repeat(40) });
    const p = addPin(addPin(emptyPins(), analyzed(g), NOW), analyzed({ ...g, commit: 'b'.repeat(40) }), NOW);
    expect(p.sources[g.name]!.ref).toBe('b'.repeat(40));
  });

  it('revokePins removes from both maps and is pure', () => {
    let p = addPin(emptyPins(), analyzed(pkg(), fp(D1)), NOW);
    p = addPin(p, analyzed(pkg({ source: 'git', commit: 'c'.repeat(40) }), undefined), NOW);
    const r = revokePins(p, '@kitty-fixture/a');
    expect(hasPin(r, '@kitty-fixture/a')).toBe(false);
    expect(hasPin(p, '@kitty-fixture/a')).toBe(true);
    expect(serializePins(revokePins(r, 'nope'))).toBe(serializePins(r));
  });

  it('round-trips prototype-ish package names', () => {
    let p = addPin(emptyPins(), analyzed(pkg({ name: '__proto__' }), fp(D1)), NOW);
    p = addPin(p, analyzed(pkg({ name: 'constructor', source: 'git', commit: 'c'.repeat(40) })), NOW);
    const s = serializePins(p);
    const back = parsePins(s);
    expect(serializePins(back)).toBe(s);
    expect(isDigestPinned(back, '__proto__', D1)).toBe(true);
    expect(hasPin(back, 'constructor')).toBe(true);
    expect(hasPin(back, 'toString')).toBe(false);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.getPrototypeOf(back.registry)).toBe(null);
  });
});

describe('parsePins validation', () => {
  const base = (): Record<string, unknown> => ({
    version: 1,
    registry: { '@kitty-fixture/a': [{ digest: D1, firstVersion: '1.0.0', approvedAt: NOW.toISOString() }] },
    sources: { g: { source: 'git', ref: 'abc' } },
  });
  const bad = (mut: (o: any) => void, re: RegExp): void => {
    const o = base();
    mut(o);
    expect(() => parsePins(JSON.stringify(o))).toThrow(PinFileError);
    expect(() => parsePins(JSON.stringify(o))).toThrow(re);
  };

  it('accepts a valid file', () => {
    expect(() => parsePins(JSON.stringify(base()))).not.toThrow();
  });

  it('rejects non-JSON and non-objects', () => {
    expect(() => parsePins('{nope')).toThrow(PinFileError);
    expect(() => parsePins('[]')).toThrow(PinFileError);
    expect(() => parsePins('null')).toThrow(PinFileError);
  });

  it('M6: rejects a duplicate key at any depth (JSON.parse would keep the last one silently)', () => {
    const one = `{"digest":"${D1}","firstVersion":"1.0.0","approvedAt":"${NOW.toISOString()}"}`;
    const cases = [
      // a second registry map replaces the reviewed one
      `{"version":1,"registry":{"@kitty-fixture/a":[${one}]},"sources":{},"registry":{}}`,
      // the same package twice: the later list wins
      `{"version":1,"registry":{"@kitty-fixture/a":[${one}],"@kitty-fixture/a":[]},"sources":{}}`,
      // a field twice inside an entry
      `{"version":1,"registry":{"@kitty-fixture/a":[{"digest":"${D1}","digest":"${'e'.repeat(64)}","firstVersion":"1.0.0","approvedAt":"${NOW.toISOString()}"}]},"sources":{}}`,
      `{"version":1,"registry":{},"sources":{"g":{"source":"git","ref":"abc","ref":"def"}}}`,
    ];
    for (const text of cases) {
      expect(() => JSON.parse(text)).not.toThrow();
      expect(() => parsePins(text), text).toThrow(PinFileError);
      expect(() => parsePins(text), text).toThrow(/duplicate key/);
    }
  });

  it('rejects wrong version', () => {
    bad((o) => (o.version = 2), /version/);
    bad((o) => delete o.version, /version/);
  });

  it('rejects unknown keys naming the path', () => {
    bad((o) => (o.extra = 1), /\$\["extra"\]/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].extra = 1), /registry\["@kitty-fixture\/a"\]\[0\]\["extra"\]/);
    bad((o) => (o.sources.g.extra = 1), /sources\["g"\]\["extra"\]/);
  });

  it('contentId (R58): optional string, no control characters, bounded', () => {
    const ok = base();
    (ok['sources'] as any).g.contentId = '10c0/abc';
    expect(parsePins(JSON.stringify(ok)).sources['g']).toEqual({ source: 'git', ref: 'abc', contentId: '10c0/abc' });
    bad((o) => (o.sources.g.contentId = 1), /sources\["g"\]\.contentId/);
    bad((o) => (o.sources.g.contentId = ''), /contentId: must not be empty/);
    bad((o) => (o.sources.g.contentId = 'a\nb'), /contentId: contains control/);
    bad((o) => (o.sources.g.contentId = 'a'.repeat(2001)), /contentId: longer than/);
  });

  it('rejects bad digests', () => {
    bad((o) => (o.registry['@kitty-fixture/a'][0].digest = 'A'.repeat(64)), /registry\["@kitty-fixture\/a"\]\[0\]\.digest/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].digest = 'a'.repeat(63)), /digest/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].digest = 5), /digest/);
  });

  it('rejects bad dates, types, and shapes', () => {
    bad((o) => (o.registry['@kitty-fixture/a'][0].approvedAt = 'yesterday'), /approvedAt/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].approvedAt = '2026-02-30T00:00:00.000Z'), /approvedAt/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].firstVersion = 1), /firstVersion/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].opaque = 'yes'), /opaque/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].note = 'a\nb'), /note/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].note = 'x'.repeat(501)), /note/);
    bad((o) => (o.registry['@kitty-fixture/a'] = {}), /registry\["@kitty-fixture\/a"\]/);
    bad((o) => (o.registry['@kitty-fixture/a'] = []), /registry\["@kitty-fixture\/a"\]/);
    bad((o) => o.registry['@kitty-fixture/a'].push({ ...o.registry['@kitty-fixture/a'][0] }), /duplicate/);
    bad((o) => (o.registry = []), /registry/);
    bad((o) => (o.sources.g.source = 'registry'), /sources\["g"\]\.source/);
    bad((o) => (o.sources.g.ref = ''), /sources\["g"\]\.ref/);
    bad((o) => delete o.sources.g.ref, /ref/);
  });

  it('quotes hostile keys so messages cannot inject log lines', () => {
    const evil = 'a\n::error::pwned';
    const check = (o: unknown): void => {
      try {
        parsePins(JSON.stringify(o));
        expect.unreachable();
      } catch (e) {
        const m = (e as Error).message;
        expect(m).toContain('unknown key');
        expect(m).not.toMatch(/[\n\r]/);
        expect(m.split('\n').some((l) => l.startsWith('::'))).toBe(false);
      }
    };
    check({ ...base(), [evil]: 1 });
    const o = base() as any;
    o.registry['@kitty-fixture/a'][0][evil] = 1;
    check(o);
    const o2 = base() as any;
    o2.sources.g[evil] = 1;
    check(o2);
  });

  it('rejects control chars and oversize in firstVersion, ref, and package names', () => {
    bad((o) => (o.registry['@kitty-fixture/a'][0].firstVersion = '1\n::error::x'), /firstVersion/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].firstVersion = '1'.repeat(201)), /firstVersion/);
    bad((o) => (o.registry['@kitty-fixture/a'][0].firstVersion = ''), /firstVersion/);
    bad((o) => (o.sources.g.ref = 'x\ny'), /ref/);
    bad((o) => (o.sources.g.ref = 'x'.repeat(2001)), /ref/);
    bad((o) => {
      o.registry['bad\nname'] = o.registry['@kitty-fixture/a'];
    }, /package name/);
    bad((o) => {
      o.registry['n'.repeat(215)] = o.registry['@kitty-fixture/a'];
    }, /package name/);
    bad((o) => {
      o.sources['bad\u0007'] = o.sources.g;
    }, /package name/);
  });

  it('never echoes more than 80 chars of user content', () => {
    const long = 'Z'.repeat(300);
    const o = base();
    (o.registry as any)[long] = 'nope';
    try {
      parsePins(JSON.stringify(o));
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain('Z'.repeat(81));
      expect((e as Error).message.length).toBeLessThan(250);
    }
    const o2 = base();
    (o2 as any)[long] = 1;
    expect(() => parsePins(JSON.stringify(o2))).toThrow(PinFileError);
    try {
      parsePins(JSON.stringify(o2));
    } catch (e) {
      expect((e as Error).message).not.toContain('Z'.repeat(81));
    }
  });
});
