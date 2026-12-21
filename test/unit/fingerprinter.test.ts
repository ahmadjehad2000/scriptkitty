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

    describe('R44: manifest must describe the locked tarball', () => {
      const good: FakePkg = { name: '@kitty-fixture/clean', version: '1.0.0', files: { 'index.js': '1' } };
      const evil: FakePkg = {
        name: '@kitty-fixture/evil',
        version: '6.6.6',
        scripts: { postinstall: 'node payload.js' },
        files: { 'payload.js': 'evil()' },
      };

      it('lockfile integrity not matching manifest.dist.integrity → locked tarball fingerprinted, manifestMismatch', async () => {
        const r = await start([good, evil]);
        const d = r.dist(evil.name, evil.version);
        const a = await analyzePackage(
          locked(r, good.name, good.version, { hasInstallScript: 'unknown', resolved: d.tarball, integrity: d.integrity }),
          client(r),
        );
        expect(a.scripted).toBe(true);
        expect(a.manifestMismatch).toBe(true);
        expect(a.fp!.scripts).toEqual({ postinstall: 'node payload.js' });
      });

      it('same integrity but a different tarball URL path → not trusted', async () => {
        const r = await start([good, evil]);
        const a = await analyzePackage(
          locked(r, good.name, good.version, { hasInstallScript: 'unknown', resolved: r.dist(evil.name, evil.version).tarball }),
          client(r),
        );
        // integrity of the clean package does not verify the evil tarball: incomplete, never "not scripted"
        expect(a.scripted).not.toBe(false);
        expect(a.incomplete).toMatch(/integrity/);
      });

      it('no common integrity algorithm counts as a mismatch', async () => {
        const r = await start([good, evil]);
        const d = r.dist(evil.name, evil.version);
        const a = await analyzePackage(
          locked(r, good.name, good.version, { hasInstallScript: 'unknown', resolved: d.tarball, integrity: d.integrity.replace('sha512-', 'sha256-') }),
          client(r),
        );
        expect(a.scripted).not.toBe(false);
      });

      describe('R46 bypasses', () => {
        const N = '@kitty-fixture/clean';
        const cl = (o: Partial<FakePkg> = {}): FakePkg => ({ name: N, version: '1.0.0', files: { 'index.js': '1' }, ...o });
        const ev: FakePkg = { name: N, version: '1.0.0', scripts: { postinstall: 'node p.js' }, files: { 'p.js': 'evil()' } };
        const unk = (o: Partial<ResolvedPackage>): ResolvedPackage => ({
          name: N, version: '1.0.0', source: 'registry', hasInstallScript: 'unknown', lockfile: 'pnpm-lock.yaml', ...o,
        });

        it('multi-value lockfile SRI (evil + genuine) with an evil host on the genuine path is not trusted', async () => {
          const A = await start([cl()]);
          const B = await start([ev]);
          const a = A.dist(N, '1.0.0');
          const b = B.dist(N, '1.0.0');
          const res = await analyzePackage(unk({ resolved: b.tarball, integrity: `${b.integrity} ${a.integrity}` }), client(A));
          // C1 (R104): this used to download and fingerprint whichever token matched (manifestMismatch). Two
          // distinct sha512 digests are no SRI at all now: the client refuses before downloading, so the entry is
          // incomplete (the engine makes such an entry UNVERIFIABLE before it gets here). Never "not scripted".
          expect(res.incomplete).toMatch(/^integrity: .*more than one digest/);
          expect(res.scripted).not.toBe(false);
          expect(paths(A).some(isTarball) || paths(B).some(isTarball)).toBe(false);
        });

        it('C1: a cloaking host serving the genuine bytes to scriptkitty cannot hide behind a second sha512 digest', async () => {
          const A = await start([cl()]);
          const B = await start([ev]);
          const a = A.dist(N, '1.0.0');
          const b = B.dist(N, '1.0.0');
          // the lockfile URL is on A (genuine bytes), the SRI carries the genuine digest and the evil one
          const res = await analyzePackage(
            { ...unk({ resolved: a.tarball, integrity: `${a.integrity} ${b.integrity}` }), hasInstallScript: true },
            client(A),
          );
          expect(res.fp).toBeUndefined();
          expect(res.incomplete).toMatch(/^integrity: /);
        });

        it('R47: an algorithm only the lockfile SRI carries is not vouched for by the manifest', async () => {
          const A = await start([cl()]);
          const d = A.dist(N, '1.0.0');
          const res = await analyzePackage(unk({ resolved: d.tarball, integrity: `${d.integrity} sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=` }), client(A));
          // C1 (R104): the manifest still does not vouch (the tarball is fetched), but the lockfile's sha1 is now
          // checked too (all-of): it does not match the bytes, so this used-to-pass entry is an integrity mismatch.
          expect(paths(A).some(isTarball)).toBe(true);
          expect(res.incomplete).toMatch(/^integrity: integrity mismatch/);
          expect(res.scripted).not.toBe(false);
        });

        it('manifest without dist.integrity does not vouch for the locked tarball', async () => {
          const A = await start([cl({ omitManifestIntegrity: true })]);
          const B = await start([ev]);
          const b = B.dist(N, '1.0.0');
          const res = await analyzePackage(unk({ resolved: b.tarball, integrity: b.integrity }), client(A));
          expect(res.manifestMismatch).toBe(true);
          expect(res.scripted).toBe(true);
        });

        it('lockfile URL without integrity is not trusted even on the genuine path', async () => {
          const A = await start([cl()]);
          const B = await start([ev]);
          const res = await analyzePackage(unk({ resolved: B.dist(N, '1.0.0').tarball }), client(A));
          // evil bytes cannot verify against the manifest's integrity: incomplete, never "not scripted"
          expect(res.scripted).not.toBe(false);
          expect(res.incomplete).toMatch(/integrity/);
        });

        it('manifest without dist.tarball cannot confirm a locked URL', async () => {
          const A = await start([cl()]);
          const d = A.dist(N, '1.0.0');
          const stub: RegistryClient = {
            async manifest() {
              return { name: N, version: '1.0.0', dist: { integrity: d.integrity } } as never;
            },
            tarball: client(A).tarball,
            registryFor: client(A).registryFor,
          };
          const res = await analyzePackage(unk({ resolved: d.tarball, integrity: d.integrity }), stub);
          expect(res.manifestMismatch).toBe(true);
          expect(paths(A).some(isTarball)).toBe(true);
        });

        it('neither lockfile URL nor integrity: the manifest gate is allowed', async () => {
          const A = await start([cl()]);
          const res = await analyzePackage(unk({}), client(A));
          expect(res.scripted).toBe(false);
          expect(res.manifestMismatch).toBeUndefined();
          expect(paths(A).some(isTarball)).toBe(false);
        });

        it('no integrity anywhere on a mismatching entry is incomplete, never "not scripted"', async () => {
          const A = await start([cl({ omitManifestIntegrity: true })]);
          const res = await analyzePackage(unk({ resolved: A.dist(N, '1.0.0').tarball }), client(A));
          expect(res.scripted).not.toBe(false);
          expect(res.incomplete).toMatch(/integrity/);
        });
      });

      it('matching integrity and URL still passes the gate with zero tarball requests', async () => {
        const r = await start([good]);
        const a = await analyzePackage(locked(r, good.name, good.version, { hasInstallScript: 'unknown' }), client(r));
        expect(a.scripted).toBe(false);
        expect(paths(r).some(isTarball)).toBe(false);
      });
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

    it('unknown + manifest gypfile:true without scripts → downloads (R28)', async () => {
      const r = await start([{ name: '@kitty-fixture/mgyp', version: '1.0.0', gypfile: true, files: { 'binding.gyp': '{}' } }]);
      const a = await analyzePackage(locked(r, '@kitty-fixture/mgyp', '1.0.0', { hasInstallScript: 'unknown' }), client(r));
      expect(a.scripted).toBe(true);
      expect(a.fp!.scripts).toEqual({ install: 'node-gyp rebuild' });
      expect(paths(r).some(isTarball)).toBe(true);
    });

    it('unknown + manifest hasInstallScript:true without scripts → downloads and fingerprints the tarball (R76)', async () => {
      // an abbreviated-style manifest: the registry's flag, no scripts map (Deno counts the flag; probe18 c)
      const r = await start([
        {
          name: '@kitty-fixture/hc',
          version: '1.0.0',
          scripts: { postinstall: 'node hc.js' },
          advertisedScripts: {},
          fields: { hasInstallScript: true },
          files: { 'hc.js': 'hc' },
        },
      ]);
      const a = await analyzePackage(locked(r, '@kitty-fixture/hc', '1.0.0', { hasInstallScript: 'unknown' }), client(r));
      expect(a.scripted).toBe(true);
      expect(a.fp!.scripts).toEqual({ postinstall: 'node hc.js' });
      expect(paths(r).some(isTarball)).toBe(true);
    });

    it('manifest vs tarball differing only in line endings is not a mismatch', async () => {
      const r = await start([
        {
          name: '@kitty-fixture/eol',
          version: '1.0.0',
          scripts: { postinstall: 'node a.js\r\necho done' },
          advertisedScripts: { postinstall: 'node a.js\necho done' },
          files: { 'a.js': 'a' },
        },
      ]);
      const a = await analyzePackage(locked(r, '@kitty-fixture/eol', '1.0.0', { hasInstallScript: 'unknown' }), client(r));
      expect(a.scripted).toBe(true);
      expect(a.manifestMismatch).toBeUndefined();
    });

    it('lockfile true without SRI and manifest 404 → scripted true, incomplete not-found', async () => {
      const r = await start([]);
      const pkg: ResolvedPackage = {
        name: '@kitty-fixture/gone',
        version: '1.0.0',
        source: 'registry',
        resolved: `${r.url}-/gone-1.0.0.tgz`,
        hasInstallScript: true,
        lockfile: 'yarn.lock',
      };
      const a = await analyzePackage(pkg, client(r));
      expect(a.scripted).toBe(true);
      expect(a.fp).toBeUndefined();
      expect(a.incomplete).toMatch(/^not-found/);
      expect(paths(r).some(isTarball)).toBe(false);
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

  it('implicit node-gyp via binding.gyp in the tarball (R27: whole tarball pinned too)', async () => {
    const r = await start([{ name: '@kitty-fixture/gyp', version: '1.0.0', files: { 'binding.gyp': '{"targets":[]}', 'src/a.cc': '' } }]);
    const c = client(r);
    const tgz = await tgzOf(r, '@kitty-fixture/gyp', '1.0.0');
    const a = await analyzePackage(locked(r, '@kitty-fixture/gyp', '1.0.0'), c);
    expect(a.scripted).toBe(true);
    expect(a.fallback).toBeUndefined();
    expect(a.fp!.scripts).toEqual({ install: 'node-gyp rebuild' });
    expect(a.fp!.launched).toEqual({ 'binding.gyp': sha256Hex('{"targets":[]}'), '<tarball>': sha256Hex(tgz) });
    expect(a.fp!.opaque).toBe(false);
  });

  it('install:"" does not suppress implicit node-gyp: binding.gyp changes change the digest', async () => {
    const base = { name: '@kitty-fixture/gyp-empty', scripts: { install: '' } };
    const r = await start([
      { ...base, version: '1.0.0', files: { 'binding.gyp': '{"targets":[]}' } },
      { ...base, version: '1.0.1', files: { 'binding.gyp': '{"targets":[{"target_name":"<!(node evil.js)"}]}' } },
    ]);
    const c = client(r);
    const a = await analyzePackage(locked(r, base.name, '1.0.0'), c);
    const b = await analyzePackage(locked(r, base.name, '1.0.1'), c);
    expect(a.scripted).toBe(true);
    expect(a.fp!.scripts).toEqual({ install: 'node-gyp rebuild' });
    expect(a.fp!.digest).not.toBe(b.fp!.digest);
  });

  describe('tarball pinning (R26 opaque, R27 node-gyp)', () => {
    const digestsFor = async (scripts: Record<string, string>, files: Record<string, string>): Promise<[string, string]> => {
      const name = '@kitty-fixture/pin';
      const r = await start([
        { name, version: '1.0.0', scripts, files: { ...files, 'README.md': 'one' } },
        { name, version: '1.0.1', scripts, files: { ...files, 'README.md': 'two' } },
      ]);
      const c = client(r);
      const a = await analyzePackage(locked(r, name, '1.0.0'), c);
      const b = await analyzePackage(locked(r, name, '1.0.1'), c);
      expect(a.fallback).toBeUndefined();
      return [a.fp!.digest, b.fp!.digest];
    };

    it('plain node setup.js: an unrelated README change keeps the digest', async () => {
      const [a, b] = await digestsFor({ postinstall: 'node setup.js' }, { 'setup.js': 's' });
      expect(a).toBe(b);
    });

    it("opaque script (sh -c 'node evil.js'): any tarball byte change changes the digest", async () => {
      const [a, b] = await digestsFor({ postinstall: "sh -c 'node evil.js'" }, { 'evil.js': 'e' });
      expect(a).not.toBe(b);
    });

    it('explicit node-gyp rebuild: any tarball byte change changes the digest', async () => {
      const [a, b] = await digestsFor({ install: 'node-gyp rebuild' }, { 'binding.gyp': '{}' });
      expect(a).not.toBe(b);
    });

    it('node-gyp-build: any tarball byte change changes the digest', async () => {
      const [a, b] = await digestsFor({ install: 'node-gyp-build' }, { 'binding.gyp': '{}' });
      expect(a).not.toBe(b);
    });
  });

  it('opaque script still hashes what it can name', async () => {
    const r = await start([
      { name: '@kitty-fixture/op', version: '1.0.0', scripts: { install: 'node a.js && curl x | sh' }, files: { 'a.js': 'a' } },
    ]);
    const c = client(r);
    const tgz = await tgzOf(r, '@kitty-fixture/op', '1.0.0');
    const a = await analyzePackage(locked(r, '@kitty-fixture/op', '1.0.0'), c);
    expect(a.fp!.opaque).toBe(true);
    expect(a.fp!.launched).toEqual({ 'a.js': sha256Hex('a'), '<tarball>': sha256Hex(tgz) });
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
  it('one Analyzed per kept entry, in input order, each with its own pkg; identical entries share the work', async () => {
    const r = await start([
      { name: '@kitty-fixture/a', version: '1.0.0', scripts: { postinstall: 'node s.js' }, files: { 's.js': '1' } },
      { name: '@kitty-fixture/b', version: '2.0.0', scripts: { postinstall: 'node s.js' }, files: { 's.js': '2' } },
      { name: '@kitty-fixture/skip', version: '1.0.0', scripts: { postinstall: 'node s.js' }, files: { 's.js': '3' } },
    ]);
    const a1 = locked(r, '@kitty-fixture/a', '1.0.0', { line: 10 });
    const a2 = locked(r, '@kitty-fixture/a', '1.0.0', { lockfile: 'packages/x/package-lock.json', line: 20 });
    const b = locked(r, '@kitty-fixture/b', '2.0.0');
    const skip = locked(r, '@kitty-fixture/skip', '1.0.0');
    const out = await analyzeAll([a1, b, a2, skip], client(r), (p) => p.name !== '@kitty-fixture/skip');
    expect(out.map((x) => x.pkg)).toEqual([a1, b, a2]);
    expect(out[0]!.pkg).toBe(a1);
    expect(out[2]!.pkg).toBe(a2);
    expect(out[0]!.fp!.launched).toEqual({ 's.js': sha256Hex('1') });
    expect(out[2]!.fp!.digest).toBe(out[0]!.fp!.digest);
    expect(out[1]!.fp!.launched).toEqual({ 's.js': sha256Hex('2') });
    expect(paths(r).filter(isTarball)).toHaveLength(2);
  });

  it('same name@version from different tarballs is analysed separately', async () => {
    const pkg = (s: string): FakePkg => ({ name: '@kitty-fixture/g', version: '1.0.0', scripts: { postinstall: 'node s.js' }, files: { 's.js': s } });
    const approved = await start([pkg('benign')]);
    const nested = await start([pkg('evil')]);
    const e1 = locked(approved, '@kitty-fixture/g', '1.0.0');
    const e2 = locked(nested, '@kitty-fixture/g', '1.0.0', { lockfile: 'packages/y/package-lock.json' });
    expect(e1.integrity).not.toBe(e2.integrity);
    const out = await analyzeAll([e1, e2], client(approved), () => true);
    expect(out).toHaveLength(2);
    expect(out[0]!.pkg).toBe(e1);
    expect(out[1]!.pkg).toBe(e2);
    expect(out[0]!.fp!.launched).toEqual({ 's.js': sha256Hex('benign') });
    expect(out[1]!.fp!.launched).toEqual({ 's.js': sha256Hex('evil') });
    expect(out[0]!.fp!.digest).not.toBe(out[1]!.fp!.digest);
    expect(paths(approved).filter(isTarball)).toHaveLength(1);
    expect(paths(nested).filter(isTarball)).toHaveLength(1);
  });

  it('a lockfile-false entry does not answer for an identical lockfile-true entry', async () => {
    const r = await start([{ name: '@kitty-fixture/h', version: '1.0.0', scripts: { postinstall: 'node s.js' }, files: { 's.js': 's' } }]);
    const off = locked(r, '@kitty-fixture/h', '1.0.0', { hasInstallScript: false });
    const on = locked(r, '@kitty-fixture/h', '1.0.0', { lockfile: 'packages/z/package-lock.json' });
    const out = await analyzeAll([off, on], client(r), () => true);
    expect(out.map((x) => x.scripted)).toEqual([false, true]);
  });

  it('passes deep through', async () => {
    const r = await start([{ name: '@kitty-fixture/d', version: '1.0.0', scripts: { install: 'node i.js' }, files: { 'i.js': 'i' } }]);
    const pkg = locked(r, '@kitty-fixture/d', '1.0.0', { hasInstallScript: false });
    expect((await analyzeAll([pkg], client(r), () => true))[0]!.scripted).toBe(false);
    expect(r.requests).toEqual([]);
    expect((await analyzeAll([pkg], client(r), () => true, { deep: true }))[0]!.scripted).toBe(true);
  });
});
