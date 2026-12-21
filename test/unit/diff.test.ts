import { describe, expect, it } from 'vitest';
import { diff as realDiff, type DiffInput } from '../../src/core/diff.js';
import type { Analyzed, PmApproval, ResolvedPackage, ScriptFingerprint } from '../../src/core/model.js';
import { addPin, emptyPins, type PinFile } from '../../src/core/pins.js';

const D = (c: string): string => c.repeat(64);
const NOW = new Date('2026-12-21T10:00:00.000Z');
const N = '@kitty-fixture/a';

const pkg = (over: Partial<ResolvedPackage> = {}): ResolvedPackage => ({
  name: N,
  version: '1.0.0',
  source: 'registry',
  hasInstallScript: true,
  lockfile: 'package-lock.json',
  line: 7,
  ...over,
});
const fp = (digest: string, opaque = false): ScriptFingerprint => ({
  hashVersion: 1,
  scripts: { postinstall: 'node x.js' },
  launched: {},
  opaque,
  digest,
});
const scripted = (digest: string, over: Partial<ResolvedPackage> = {}, extra: Partial<Analyzed> = {}): Analyzed => ({
  pkg: pkg(over),
  scripted: true,
  fp: fp(digest),
  ...extra,
});
const plain = (over: Partial<ResolvedPackage> = {}): Analyzed => ({
  pkg: pkg({ hasInstallScript: false, ...over }),
  scripted: false,
});
const pinned = (digest: string, name = N): PinFile =>
  addPin(emptyPins(), scripted(digest, { name }), NOW);
const pm = (name = N): PmApproval => ({ name, pm: 'npm', via: 'package.json#allowScripts' });
const kinds = (fs: { kind: string }[]): string[] => fs.map((f) => f.kind);
/** I2: approvals match by (name, PM of the entry's lockfile); these fixtures' entries are npm's unless a test says otherwise. */
const LOCKFILE_PMS: DiffInput['lockfilePms'] = { 'package-lock.json': 'npm', 'bun.lock': 'bun' };
const diff = (i: Omit<DiffInput, 'lockfilePms'> & Partial<Pick<DiffInput, 'lockfilePms'>>) => realDiff({ lockfilePms: LOCKFILE_PMS, ...i });

describe('diff', () => {
  it('pinned + same digest -> silent; version bump with same digest -> silent', () => {
    const pins = pinned(D('a'));
    expect(diff({ head: [scripted(D('a'))], base: [scripted(D('a'))], pins, pmApprovals: [] })).toEqual([]);
    expect(
      diff({ head: [scripted(D('a'), { version: '1.0.1' })], base: [scripted(D('a'))], pins, pmApprovals: [] }),
    ).toEqual([]);
  });

  it('pinned + different digest -> CHANGED_APPROVED with details', () => {
    const f = diff({ head: [scripted(D('b'))], base: [], pins: pinned(D('a')), pmApprovals: [] });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      kind: 'CHANGED_APPROVED',
      severity: 'high',
      name: N,
      version: '1.0.0',
      fromVersion: '1.0.0',
      lockfile: 'package-lock.json',
      line: 7,
      digest: D('b'),
      detail: 'digest bbbbbbbbbbbb not in approved set (1 approved)',
    });
  });

  it('pinned package that gains a script previously absent -> CHANGED_APPROVED', () => {
    const f = diff({ head: [scripted(D('c'), { version: '1.1.0' })], base: [plain()], pins: pinned(D('a')), pmApprovals: [] });
    expect(kinds(f)).toEqual(['CHANGED_APPROVED']);
  });

  it('suffixes for opaque, fallback and manifest mismatch', () => {
    const a: Analyzed = {
      pkg: pkg(),
      scripted: true,
      fp: fp(D('b'), true),
      fallback: 'tarball',
      fallbackReason: 'too big',
      manifestMismatch: true,
    };
    const [f] = diff({ head: [a], base: [], pins: pinned(D('a')), pmApprovals: [] });
    expect(f!.opaque).toBe(true);
    expect(f!.detail).toBe(
      'digest bbbbbbbbbbbb not in approved set (1 approved) · launched files unknown · whole-tarball pin (too big) · registry manifest disagrees with tarball',
    );
  });

  it('PM-approved without pin: unchanged -> PM_APPROVED_UNPINNED', () => {
    const f = diff({ head: [scripted(D('a'))], base: [scripted(D('a'), { version: '0.9.0' })], pins: emptyPins(), pmApprovals: [pm()] });
    expect(kinds(f)).toEqual(['PM_APPROVED_UNPINNED']);
    expect(f[0]!.severity).toBe('info');
  });

  // I2 (R104): this used to be "no base or name absent from base -> PM_APPROVED_UNPINNED". A name the base's
  // allowlist approves ahead of time (or a stale entry) let a brand-new scripted dependency pass as info under
  // --base. Without a base nothing changes; with one, a name absent from the base is new install-time code.
  it('PM-approved without pin: no base -> PM_APPROVED_UNPINNED; name absent from base -> NEW_SCRIPTED', () => {
    expect(kinds(diff({ head: [scripted(D('a'))], pins: emptyPins(), pmApprovals: [pm()] }))).toEqual(['PM_APPROVED_UNPINNED']);
    const f = diff({ head: [scripted(D('a'))], base: [], pins: emptyPins(), pmApprovals: [pm()] });
    expect(kinds(f)).toEqual(['NEW_SCRIPTED']);
    expect(f[0]!.severity).toBe('high');
    expect(f[0]!.detail).toMatch(/^approved by name; not in base/);
    const other = diff({ head: [scripted(D('a'))], base: [scripted(D('a'), { name: `${N}-other` })], pins: emptyPins(), pmApprovals: [pm()] });
    expect(kinds(other)).toEqual(['NEW_SCRIPTED']);
  });

  it('I2: approvals match by (name, PM of the entry\'s lockfile); another PM\'s allowlist approves nothing here', () => {
    const bunOnly: PmApproval = { name: N, pm: 'bun', via: 'package.json#trustedDependencies' };
    // npm entry, bun approval: unapproved
    expect(kinds(diff({ head: [scripted(D('a'))], pins: emptyPins(), pmApprovals: [bunOnly] }))).toEqual(['PENDING']);
    expect(kinds(diff({ head: [scripted(D('a'))], base: [], pins: emptyPins(), pmApprovals: [bunOnly] }))).toEqual(['NEW_SCRIPTED']);
    expect(kinds(diff({ head: [scripted(D('b'))], base: [scripted(D('a'))], pins: emptyPins(), pmApprovals: [bunOnly] }))).toEqual(['NEW_SCRIPTED']);
    // the bun entry of the same name is approved by it
    const bunEntry = scripted(D('a'), { lockfile: 'bun.lock' });
    expect(kinds(diff({ head: [bunEntry], pins: emptyPins(), pmApprovals: [bunOnly] }))).toEqual(['PM_APPROVED_UNPINNED']);
    // an entry of a lockfile with no known PM is never approved
    expect(kinds(diff({ head: [scripted(D('a'), { lockfile: 'other/package-lock.json' })], pins: emptyPins(), pmApprovals: [pm()] }))).toEqual(['PENDING']);
  });

  it('PM-approved without pin: digest differs or base unscripted -> CHANGED_APPROVED', () => {
    const differs = diff({ head: [scripted(D('b'))], base: [scripted(D('a'))], pins: emptyPins(), pmApprovals: [pm()] });
    expect(kinds(differs)).toEqual(['CHANGED_APPROVED']);
    expect(differs[0]!.detail).toContain('differs from base');
    const unscripted = diff({ head: [scripted(D('b'))], base: [plain()], pins: emptyPins(), pmApprovals: [pm()] });
    expect(kinds(unscripted)).toEqual(['CHANGED_APPROVED']);
    expect(unscripted[0]!.detail).toContain('base had no install scripts');
  });

  it('PM-approved: head digest matching ANY base entry of the name is unchanged', () => {
    const f = diff({
      head: [scripted(D('b'))],
      base: [scripted(D('a'), { version: '1.0.0' }), scripted(D('b'), { version: '2.0.0' })],
      pins: emptyPins(),
      pmApprovals: [pm()],
    });
    expect(kinds(f)).toEqual(['PM_APPROVED_UNPINNED']);
  });

  it('unapproved: NEW_SCRIPTED when base lacks scripts, PENDING when already scripted, PENDING without base', () => {
    expect(kinds(diff({ head: [scripted(D('a'))], base: [], pins: emptyPins(), pmApprovals: [] }))).toEqual(['NEW_SCRIPTED']);
    expect(kinds(diff({ head: [scripted(D('a'))], base: [plain()], pins: emptyPins(), pmApprovals: [] }))).toEqual(['NEW_SCRIPTED']);
    expect(
      kinds(diff({ head: [scripted(D('a'))], base: [scripted(D('a'), { version: '0.9.0' })], pins: emptyPins(), pmApprovals: [] })),
    ).toEqual(['PENDING']);
    const f = diff({ head: [scripted(D('a'))], pins: emptyPins(), pmApprovals: [] });
    expect(kinds(f)).toEqual(['PENDING']);
    expect(f[0]!.severity).toBe('warn');
  });

  it('non-registry: UNVERIFIABLE unless the exact ref is pinned', () => {
    const g = (commit: string): Analyzed => ({
      pkg: pkg({ source: 'git', commit, hasInstallScript: 'unknown' }),
      scripted: 'unknown',
    });
    expect(kinds(diff({ head: [g('a'.repeat(40))], pins: emptyPins(), pmApprovals: [] }))).toEqual(['UNVERIFIABLE']);
    const pins = addPin(emptyPins(), g('a'.repeat(40)), NOW);
    expect(diff({ head: [g('a'.repeat(40))], pins, pmApprovals: [] })).toEqual([]);
    expect(kinds(diff({ head: [g('d'.repeat(40))], pins, pmApprovals: [] }))).toEqual(['UNVERIFIABLE']);
  });

  it('git/tarball/file are UNVERIFIABLE even when scripted:false', () => {
    for (const source of ['git', 'tarball', 'file'] as const) {
      const a: Analyzed = { pkg: pkg({ source, resolved: 'x://y', hasInstallScript: false }), scripted: false };
      const f = diff({ head: [a], pins: emptyPins(), pmApprovals: [] });
      expect(f.map((x) => [x.kind, x.detail])).toEqual([['UNVERIFIABLE', `${source} dependency: not pinned`]]);
    }
    const a = (commit: string): Analyzed => ({ pkg: pkg({ source: 'git', commit }), scripted: false });
    const f = diff({ head: [a('d'.repeat(40))], pins: addPin(emptyPins(), a('a'.repeat(40)), NOW), pmApprovals: [] });
    expect(f[0]!.detail).toBe('git dependency: pinned ref differs');
  });

  it('workspace and link never produce findings', () => {
    for (const source of ['workspace', 'link'] as const) {
      for (const extra of [{}, { incomplete: 'boom' }, { scripted: 'unknown' as const }]) {
        const a: Analyzed = { pkg: pkg({ source }), scripted: true, ...extra };
        expect(diff({ head: [a], pins: emptyPins(), pmApprovals: [] })).toEqual([]);
      }
    }
  });

  it('incomplete non-registry entry -> INCOMPLETE', () => {
    const a: Analyzed = { pkg: pkg({ source: 'git' }), scripted: 'unknown', incomplete: 'no network' };
    expect(kinds(diff({ head: [a], pins: emptyPins(), pmApprovals: [] }))).toEqual(['INCOMPLETE']);
  });

  it('unapproved scripted with changed digest vs scripted base -> NEW_SCRIPTED (R31)', () => {
    const f = diff({ head: [scripted(D('b'), { version: '1.1.0' })], base: [scripted(D('a'))], pins: emptyPins(), pmApprovals: [] });
    expect(f.map((x) => [x.kind, x.detail])).toEqual([['NEW_SCRIPTED', 'install code changed since base (not approved)']]);
    const same = diff({ head: [scripted(D('a'), { version: '1.1.0' })], base: [scripted(D('a'))], pins: emptyPins(), pmApprovals: [] });
    expect(kinds(same)).toEqual(['PENDING']);
    const noDigest: Analyzed = { pkg: pkg(), scripted: true, incomplete: 'x' };
    const g = diff({ head: [scripted(D('a'))], base: [noDigest], pins: emptyPins(), pmApprovals: [] });
    expect(kinds(g)).toEqual(['NEW_SCRIPTED']);
  });

  it('pin wins over PM approval when both exist', () => {
    const f = diff({ head: [scripted(D('b'))], base: [scripted(D('b'))], pins: pinned(D('a')), pmApprovals: [pm()] });
    expect(f.map((x) => [x.kind, x.fromVersion])).toEqual([['CHANGED_APPROVED', '1.0.0']]);
  });

  it('a source-only pin does not approve a registry head entry', () => {
    const pins = addPin(emptyPins(), { pkg: pkg({ source: 'git', commit: 'c'.repeat(40) }), scripted: 'unknown' }, NOW);
    expect(kinds(diff({ head: [scripted(D('a'))], base: [], pins, pmApprovals: [] }))).toEqual(['NEW_SCRIPTED']);
    expect(kinds(diff({ head: [scripted(D('a'))], base: [scripted(D('a'))], pins, pmApprovals: [] }))).toEqual(['PENDING']);
  });

  it('suffixes appear on NEW_SCRIPTED and PENDING', () => {
    const mk = (): Analyzed => ({ pkg: pkg(), scripted: true, fp: fp(D('a'), true), manifestMismatch: true });
    const n = diff({ head: [mk()], base: [], pins: emptyPins(), pmApprovals: [] });
    expect(n[0]!.detail).toBe('new install scripts, not approved · launched files unknown · registry manifest disagrees with tarball');
    const p = diff({ head: [mk()], base: [mk()], pins: emptyPins(), pmApprovals: [] });
    expect(p[0]!.detail).toBe('install scripts not approved · launched files unknown · registry manifest disagrees with tarball');
  });

  it('incomplete yields only INCOMPLETE, even for approved packages', () => {
    const a: Analyzed = { pkg: pkg(), scripted: true, incomplete: 'ENOTFOUND: boom' };
    const f = diff({ head: [a], pins: pinned(D('a')), pmApprovals: [pm()] });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: 'INCOMPLETE', severity: 'warn', detail: 'ENOTFOUND: boom' });
  });

  it('unknown scripted without fp, or scripted without fp, is INCOMPLETE', () => {
    const u = diff({ head: [{ pkg: pkg(), scripted: 'unknown' }], pins: emptyPins(), pmApprovals: [] });
    expect(u[0]).toMatchObject({ kind: 'INCOMPLETE', detail: 'could not determine install scripts' });
    const s = diff({ head: [{ pkg: pkg(), scripted: true }], pins: emptyPins(), pmApprovals: [] });
    expect(s[0]).toMatchObject({ kind: 'INCOMPLETE', detail: 'no fingerprint' });
  });

  it('STALE_PIN for registry and source pins absent from head', () => {
    const pins = addPin(pinned(D('a'), '@kitty-fixture/gone'), { pkg: pkg({ name: '@kitty-fixture/g', source: 'git', commit: 'c'.repeat(40) }), scripted: 'unknown' }, NOW);
    const f = diff({ head: [plain({ name: '@kitty-fixture/other' })], pins, pmApprovals: [] });
    expect(f.map((x) => [x.kind, x.name, x.version, x.severity])).toEqual([
      ['STALE_PIN', '@kitty-fixture/g', undefined, 'info'],
      ['STALE_PIN', '@kitty-fixture/gone', undefined, 'info'],
    ]);
  });

  it('two versions of one name: only the unpinned digest is flagged (multiple-versions)', () => {
    const f = diff({
      head: [scripted(D('a'), { version: '1.0.0' }), scripted(D('b'), { version: '2.0.0' })],
      base: [scripted(D('a'), { version: '1.0.0' })],
      pins: pinned(D('a')),
      pmApprovals: [],
    });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: 'CHANGED_APPROVED', version: '2.0.0', lockfile: 'package-lock.json' });
  });

  it('deduplicates identical findings but keeps different lockfiles', () => {
    const a = scripted(D('a'));
    const b = scripted(D('a'), { lockfile: 'other/package-lock.json' });
    const f = diff({ head: [a, structuredClone(a), b], pins: emptyPins(), pmApprovals: [] });
    expect(f.map((x) => x.lockfile)).toEqual(['other/package-lock.json', 'package-lock.json']);
  });

  it('sorts by severity, then name, then version, then lockfile', () => {
    const f = diff({
      head: [
        scripted(D('a'), { name: '@kitty-fixture/z' }),
        scripted(D('a'), { name: '@kitty-fixture/b', version: '2.0.0' }),
        scripted(D('b'), { name: '@kitty-fixture/b', version: '1.0.0' }),
        { pkg: pkg({ name: '@kitty-fixture/c', source: 'git', commit: 'e'.repeat(40) }), scripted: 'unknown' },
      ],
      base: [],
      pins: pinned(D('f'), '@kitty-fixture/old'),
      pmApprovals: [],
    });
    expect(f.map((x) => `${x.kind}:${x.name}@${x.version ?? ''}`)).toEqual([
      'NEW_SCRIPTED:@kitty-fixture/b@1.0.0',
      'NEW_SCRIPTED:@kitty-fixture/b@2.0.0',
      'UNVERIFIABLE:@kitty-fixture/c@1.0.0',
      'NEW_SCRIPTED:@kitty-fixture/z@1.0.0',
      'STALE_PIN:@kitty-fixture/old@',
    ]);
  });

  it('unscripted packages produce nothing', () => {
    expect(diff({ head: [plain()], base: [plain()], pins: emptyPins(), pmApprovals: [] })).toEqual([]);
  });
});
