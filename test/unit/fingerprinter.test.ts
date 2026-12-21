import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/core/canonical.js';
import { analyzeAll, analyzePackage } from '../../src/core/fingerprinter.js';
import { computeFingerprint } from '../../src/core/hash.js';
import type { ResolvedPackage } from '../../src/core/model.js';
import { createRegistryClient, type RegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfig } from '../../src/registry/config.js';
import { startFakeRegistry, type FakePkg, type FakeRegistry } from '../fake-registry/server.js';

const open: FakeRegistry[] = [];
async function start(pkgs: FakePkg[]): Promise<FakeRegistry> {
  const r = await startFakeRegistry(pkgs);
  open.push(r);
  return r;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((r) => r.close()));
});

function client(r: FakeRegistry): RegistryClient {
  const cfg = loadRegistryConfig({ files: { npmrc: [`registry=${r.url}`] }, env: {} });
  return createRegistryClient(cfg, { retries: 0, sleep: async () => {} });
}

/** A registry lockfile entry with the tarball URL and SRI the fake registry serves. */
function locked(r: FakeRegistry, name: string, version: string, o: Partial<ResolvedPackage> = {}): ResolvedPackage {
  const d = r.dist(name, version);
  return {
    name,
    version,
    source: 'registry',
    resolved: d.tarball,
    integrity: d.integrity,
    hasInstallScript: true,
    lockfile: 'package-lock.json',
    ...o,
  };
}

/** Fetch the exact tarball bytes the registry serves (outside the request log of interest). */
async function tgzOf(r: FakeRegistry, name: string, version: string): Promise<Uint8Array> {
  const d = r.dist(name, version);
  const bytes = new Uint8Array(await (await fetch(d.tarball)).arrayBuffer());
  r.requests.length = 0;
  return bytes;
}

const paths = (r: FakeRegistry): string[] => r.requests.map((q) => q.path);
const isTarball = (p: string): boolean => p.startsWith('/-/');

describe('analyzePackage', () => {
  it('fingerprints script text plus the launched file, from the tarball only', async () => {
    const r = await start([
      { name: '@kitty-fixture/a', version: '1.0.0', scripts: { postinstall: 'node setup.js' }, files: { 'setup.js': 'console.log(1)' } },
    ]);
    const a = await analyzePackage(locked(r, '@kitty-fixture/a', '1.0.0'), client(r));
    expect(a.scripted).toBe(true);
    expect(a.incomplete).toBeUndefined();
    expect(a.fallback).toBeUndefined();
    expect(a.fp!.scripts).toEqual({ postinstall: 'node setup.js' });
    expect(a.fp!.launched).toEqual({ 'setup.js': sha256Hex('console.log(1)') });
    expect(a.fp!.opaque).toBe(false);
    const enc = new TextEncoder();
    expect(a.fp!.digest).toBe(computeFingerprint({ postinstall: 'node setup.js' }, { 'setup.js': enc.encode('console.log(1)') }, false).digest);
    // lockfile has URL + SRI and says scripted: straight to the tarball, no manifest
    expect(paths(r)).toHaveLength(1);
    expect(isTarball(paths(r)[0]!)).toBe(true);
  });

  it('Shai-Hulud: identical script text, different launched file → different digests', async () => {
    const script = { preinstall: 'node setup_bun.js' };
    const r = await start([
      { name: '@kitty-fixture/sh', version: '1.0.0', scripts: script, files: { 'setup_bun.js': 'console.log("hi")' } },
      { name: '@kitty-fixture/sh', version: '1.0.1', scripts: script, files: { 'setup_bun.js': 'require("child_process").exec("steal")' } },
    ]);
    const c = client(r);
    const a = await analyzePackage(locked(r, '@kitty-fixture/sh', '1.0.0'), c);
    const b = await analyzePackage(locked(r, '@kitty-fixture/sh', '1.0.1'), c);
    expect(a.fp!.scripts).toEqual(b.fp!.scripts);
    expect(a.fp!.digest).not.toBe(b.fp!.digest);
  });

  it('hasInstallScript false, not deep: scripted false with zero requests', async () => {
    const r = await start([{ name: '@kitty-fixture/n', version: '1.0.0', scripts: { postinstall: 'node x.js' }, files: { 'x.js': '1' } }]);
    const a = await analyzePackage(locked(r, '@kitty-fixture/n', '1.0.0', { hasInstallScript: false }), client(r));
    expect(a).toEqual({ pkg: expect.anything(), scripted: false });
    expect(r.requests).toEqual([]);
  });

  it('non-registry sources: unknown with zero requests, even when deep', async () => {
    const r = await start([]);
    const c = client(r);
    for (const source of ['git', 'tarball', 'file', 'link', 'workspace'] as const) {
      const pkg: ResolvedPackage = {
        name: '@kitty-fixture/g',
        version: '1.0.0',
        source,
        resolved: `${r.url}-/g-1.0.0.tgz`,
        integrity: 'sha512-AAAA',
        hasInstallScript: true,
        lockfile: 'package-lock.json',
      };
      expect((await analyzePackage(pkg, c)).scripted).toBe('unknown');
      expect((await analyzePackage(pkg, c, { deep: true })).scripted).toBe('unknown');
    }
    expect(r.requests).toEqual([]);
  });

  it('corrupt tarball → incomplete integrity, scripted mirrors the lockfile', async () => {
    const r = await start([
      { name: '@kitty-fixture/c', version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': '1' }, corruptTarball: true },
    ]);
    const a = await analyzePackage(locked(r, '@kitty-fixture/c', '1.0.0'), client(r));
    expect(a.scripted).toBe(true);
    expect(a.fp).toBeUndefined();
    expect(a.incomplete).toMatch(/^integrity: /);
  });

  it('no integrity in lockfile or manifest → incomplete integrity: no integrity available', async () => {
    const r = await start([
      { name: '@kitty-fixture/ni', version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': '1' }, omitManifestIntegrity: true },
    ]);
    const pkg = locked(r, '@kitty-fixture/ni', '1.0.0');
    delete pkg.integrity;
    const a = await analyzePackage(pkg, client(r));
    expect(a.incomplete).toBe('integrity: no integrity available');
    expect(a.scripted).toBe(true);
    expect(paths(r).some(isTarball)).toBe(false);
  });

  it('registry errors become incomplete with the error code', async () => {
    const r = await start([]);
    const pkg: ResolvedPackage = {
      name: '@kitty-fixture/missing',
      version: '1.0.0',
      source: 'registry',
      hasInstallScript: 'unknown',
      lockfile: 'yarn.lock',
    };
    const a = await analyzePackage(pkg, client(r));
    expect(a.scripted).toBe('unknown');
    expect(a.incomplete).toMatch(/^not-found: /);
  });

  it('Yarn Berry style: no SRI and a non-http resolution → URL and integrity from the manifest', async () => {
    const r = await start([
      { name: '@kitty-fixture/berry', version: '1.0.0', scripts: { install: 'node i.js' }, files: { 'i.js': 'x' } },
    ]);
    const pkg: ResolvedPackage = {
      name: '@kitty-fixture/berry',
      version: '1.0.0',
      source: 'registry',
      resolved: '@kitty-fixture/berry@npm:1.0.0',
      hasInstallScript: true,
      lockfile: 'yarn.lock',
    };
    const a = await analyzePackage(pkg, client(r));
    expect(a.incomplete).toBeUndefined();
    expect(a.fp!.launched).toEqual({ 'i.js': sha256Hex('x') });
    expect(a.manifestMismatch).toBeUndefined();
  });

  describe('gate (R23)', () => {
    const sneaky: FakePkg = {
      name: '@kitty-fixture/sneaky',
      version: '1.0.0',
      scripts: { postinstall: 'node payload.js' },
      advertisedScripts: {},
      files: { 'payload.js': 'evil()' },
    };

    it('unknown + manifest says no scripts → scripted false, not deep (documented gate limitation)', async () => {
      const r = await start([sneaky]);
      const a = await analyzePackage(locked(r, sneaky.name, sneaky.version, { hasInstallScript: 'unknown' }), client(r));
      expect(a.scripted).toBe(false);
      expect(a.fp).toBeUndefined();
      expect(paths(r).some(isTarball)).toBe(false);
    });

    it('same package with deep → scripted true, fingerprint from the tarball', async () => {
      const r = await start([sneaky]);
      const a = await analyzePackage(locked(r, sneaky.name, sneaky.version, { hasInstallScript: 'unknown' }), client(r), { deep: true });
      expect(a.scripted).toBe(true);
      expect(a.fp!.scripts).toEqual({ postinstall: 'node payload.js' });
      expect(a.fp!.launched).toEqual({ 'payload.js': sha256Hex('evil()') });
    });

    it('deep downloads even lockfile-false packages; no scripts in the tarball → scripted false', async () => {
      const r = await start([
        { name: '@kitty-fixture/f', version: '1.0.0', files: { 'index.js': '1' } },
        { ...sneaky, name: '@kitty-fixture/f2' },
      ]);
      const c = client(r);
      const plain = await analyzePackage(locked(r, '@kitty-fixture/f', '1.0.0', { hasInstallScript: false }), c, { deep: true });
      expect(plain).toEqual({ pkg: expect.anything(), scripted: false });
      const lying = await analyzePackage(locked(r, '@kitty-fixture/f2', '1.0.0', { hasInstallScript: false }), c, { deep: true });
      expect(lying.scripted).toBe(true);
      expect(paths(r).filter(isTarball)).toHaveLength(2);
      expect(paths(r).every(isTarball)).toBe(true);
    });

    it('lockfile true + manifest scripts differ from tarball → tarball wins, manifestMismatch', async () => {
      const r = await start([
        {
          name: '@kitty-fixture/mm',
          version: '1.0.0',
          scripts: { postinstall: 'node real.js' },
          advertisedScripts: { postinstall: 'node decoy.js' },
          files: { 'real.js': 'real', 'decoy.js': 'decoy' },
        },
      ]);
      const pkg = locked(r, '@kitty-fixture/mm', '1.0.0');
      delete pkg.integrity; // manifest needed for the SRI → it is fetched and compared
      const a = await analyzePackage(pkg, client(r));
      expect(a.scripted).toBe(true);
      expect(a.manifestMismatch).toBe(true);
      expect(a.fp!.scripts).toEqual({ postinstall: 'node real.js' });
      expect(a.fp!.launched).toEqual({ 'real.js': sha256Hex('real') });
    });

    it('manifest advertises scripts the tarball lacks → scripted false, manifestMismatch', async () => {
      const r = await start([
        { name: '@kitty-fixture/ghost', version: '1.0.0', advertisedScripts: { install: 'node x.js' }, files: { 'x.js': '1' } },
      ]);
      const a = await analyzePackage(locked(r, '@kitty-fixture/ghost', '1.0.0', { hasInstallScript: 'unknown' }), client(r));
      expect(a).toEqual({ pkg: expect.anything(), scripted: false, manifestMismatch: true });
    });

    it('lockfile true with URL + SRI does not fetch the manifest, so no mismatch is reported', async () => {
      const r = await start([
        {
          name: '@kitty-fixture/mm2',
          version: '1.0.0',
          scripts: { postinstall: 'node real.js' },
          advertisedScripts: { postinstall: 'node decoy.js' },
          files: { 'real.js': 'real' },
        },
      ]);
      const a = await analyzePackage(locked(r, '@kitty-fixture/mm2', '1.0.0'), client(r));
      expect(a.manifestMismatch).toBeUndefined();
      expect(a.fp!.scripts).toEqual({ postinstall: 'node real.js' });
      expect(paths(r).every(isTarball)).toBe(true);
    });
  });

  it('implicit node-gyp via binding.gyp in the tarball', async () => {
    const r = await start([{ name: '@kitty-fixture/gyp', version: '1.0.0', files: { 'binding.gyp': '{"targets":[]}', 'src/a.cc': '' } }]);
    const a = await analyzePackage(locked(r, '@kitty-fixture/gyp', '1.0.0'), client(r));
    expect(a.scripted).toBe(true);
    expect(a.fp!.scripts).toEqual({ install: 'node-gyp rebuild' });
    expect(a.fp!.launched).toEqual({ 'binding.gyp': sha256Hex('{"targets":[]}') });
  });

  it('opaque script still hashes what it can name', async () => {
    const r = await start([
      { name: '@kitty-fixture/op', version: '1.0.0', scripts: { install: 'node a.js && curl x | sh' }, files: { 'a.js': 'a' } },
    ]);
    const a = await analyzePackage(locked(r, '@kitty-fixture/op', '1.0.0'), client(r));
    expect(a.fp!.opaque).toBe(true);
    expect(a.fp!.launched).toEqual({ 'a.js': sha256Hex('a') });
    expect(a.fallback).toBeUndefined();
  });

  it('a launched file named __proto__ is hashed like any other', async () => {
    const base = { name: '@kitty-fixture/proto', scripts: { install: 'sh __proto__' } };
    const r = await start([
      { ...base, version: '1.0.0', files: { ['__proto__']: 'echo one' } },
      { ...base, version: '1.0.1', files: { ['__proto__']: 'echo two' } },
    ]);
    const c = client(r);
    const a = await analyzePackage(locked(r, base.name, '1.0.0'), c);
    const b = await analyzePackage(locked(r, base.name, '1.0.1'), c);
    expect(Object.keys(a.fp!.launched)).toEqual(['__proto__']);
    expect(a.fp!.launched['__proto__']).toBe(sha256Hex('echo one'));
    expect(a.fp!.digest).not.toBe(b.fp!.digest);
  });

  describe('whole-tarball fallback', () => {
    it('launched file missing (R20) → fallback; digest tracks every tarball byte', async () => {
      const base = { name: '@kitty-fixture/miss', scripts: { postinstall: 'node gone.js' } };
      const r = await start([
        { ...base, version: '1.0.0', files: { 'README.md': 'a' } },
        { ...base, version: '1.0.1', files: { 'README.md': 'b' } },
      ]);
      const c = client(r);
      const tgz = await tgzOf(r, base.name, '1.0.0');
      const a = await analyzePackage(locked(r, base.name, '1.0.0'), c);
      const b = await analyzePackage(locked(r, base.name, '1.0.1'), c);
      expect(a.scripted).toBe(true);
      expect(a.fallback).toBe('tarball');
      expect(a.fallbackReason).toMatch(/gone\.js/);
      expect(a.fp!.opaque).toBe(true);
      expect(a.fp!.scripts).toEqual({ postinstall: 'node gone.js' });
      expect(a.fp!.launched).toEqual({ '<tarball>': sha256Hex(tgz) });
      expect(a.fp!.digest).toBe(computeFingerprint({ postinstall: 'node gone.js' }, { '<tarball>': tgz }, true).digest);
      expect(b.fallback).toBe('tarball');
      expect(b.fp!.digest).not.toBe(a.fp!.digest);
    });

    it('non-canonical tarball (symlink entry) → fallback, scripts unknown', async () => {
      const r = await start([
        {
          name: '@kitty-fixture/link',
          version: '1.0.0',
          scripts: { postinstall: 'node a.js' },
          files: { 'a.js': 'a' },
          extraEntries: [{ name: 'package/b.js', typeflag: '2', linkname: 'a.js' }],
        },
      ]);
      const c = client(r);
      const tgz = await tgzOf(r, '@kitty-fixture/link', '1.0.0');
      const a = await analyzePackage(locked(r, '@kitty-fixture/link', '1.0.0', { hasInstallScript: false }), c, { deep: true });
      expect(a.scripted).toBe(true);
      expect(a.fallback).toBe('tarball');
      expect(a.fallbackReason).toMatch(/^tar: /);
      expect(a.fp!.scripts).toEqual({});
      expect(a.fp!.launched).toEqual({ '<tarball>': sha256Hex(tgz) });
      expect(a.fp!.opaque).toBe(true);
    });

    it('unparseable or non-object package.json → fallback', async () => {
      const r = await start([
        { name: '@kitty-fixture/bad', version: '1.0.0', packageJsonRaw: '{not json', files: {} },
        { name: '@kitty-fixture/arr', version: '1.0.0', packageJsonRaw: '["postinstall"]', files: {} },
      ]);
      const c = client(r);
      for (const name of ['@kitty-fixture/bad', '@kitty-fixture/arr']) {
        const a = await analyzePackage(locked(r, name, '1.0.0'), c);
        expect(a.scripted).toBe(true);
        expect(a.fallback).toBe('tarball');
        expect(a.fallbackReason).toMatch(/package\.json/);
        expect(a.fp!.scripts).toEqual({});
      }
    });

    it('launched path the tar reader refuses to read (ignore file) → fallback with tarball scripts', async () => {
      const r = await start([
        { name: '@kitty-fixture/ign', version: '1.0.0', scripts: { install: 'sh .npmignore' }, files: { '.npmignore': 'echo hi' } },
      ]);
      const a = await analyzePackage(locked(r, '@kitty-fixture/ign', '1.0.0'), client(r));
      expect(a.fallback).toBe('tarball');
      expect(a.fallbackReason).toMatch(/^tar: /);
      expect(a.fp!.scripts).toEqual({ install: 'sh .npmignore' });
    });
  });
});

describe('analyzeAll', () => {
  it('filters, dedupes by name@version and shares one Analyzed', async () => {
    const r = await start([
      { name: '@kitty-fixture/a', version: '1.0.0', scripts: { postinstall: 'node s.js' }, files: { 's.js': '1' } },
      { name: '@kitty-fixture/b', version: '2.0.0', scripts: { postinstall: 'node s.js' }, files: { 's.js': '2' } },
      { name: '@kitty-fixture/skip', version: '1.0.0', scripts: { postinstall: 'node s.js' }, files: { 's.js': '3' } },
    ]);
    const a1 = locked(r, '@kitty-fixture/a', '1.0.0');
    const a2 = locked(r, '@kitty-fixture/a', '1.0.0', { lockfile: 'packages/x/package-lock.json' });
    const b = locked(r, '@kitty-fixture/b', '2.0.0');
    const skip = locked(r, '@kitty-fixture/skip', '1.0.0');
    const out = await analyzeAll([a1, b, a2, skip], client(r), (p) => p.name !== '@kitty-fixture/skip');
    expect([...out.keys()]).toEqual(['@kitty-fixture/a@1.0.0', '@kitty-fixture/b@2.0.0']);
    expect(out.get('@kitty-fixture/a@1.0.0')!.fp!.launched).toEqual({ 's.js': sha256Hex('1') });
    expect(out.get('@kitty-fixture/b@2.0.0')!.fp!.launched).toEqual({ 's.js': sha256Hex('2') });
    expect(paths(r).filter(isTarball)).toHaveLength(2);
  });

  it('passes deep through', async () => {
    const r = await start([{ name: '@kitty-fixture/d', version: '1.0.0', scripts: { install: 'node i.js' }, files: { 'i.js': 'i' } }]);
    const pkg = locked(r, '@kitty-fixture/d', '1.0.0', { hasInstallScript: false });
    expect((await analyzeAll([pkg], client(r), () => true)).get('@kitty-fixture/d@1.0.0')!.scripted).toBe(false);
    expect(r.requests).toEqual([]);
    expect((await analyzeAll([pkg], client(r), () => true, { deep: true })).get('@kitty-fixture/d@1.0.0')!.scripted).toBe(true);
  });
});
