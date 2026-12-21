import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/core/canonical.js';
import { createFsCache, defaultCacheDir, type Cache } from '../../src/registry/cache.js';
import { createRegistryClient, RegistryError, type ClientOptions } from '../../src/registry/client.js';
import { loadRegistryConfig } from '../../src/registry/config.js';
import { startFakeRegistry, type FakePkg, type FakeRegistry } from '../fake-registry/server.js';

const pkgA: FakePkg = {
  name: '@kitty-fixture/a',
  version: '1.0.0',
  scripts: { postinstall: 'node setup.js' },
  gypfile: true,
  files: { 'setup.js': 'console.log(1)' },
};
const pkgB: FakePkg = { name: '@kitty-fixture/b', version: '2.0.0', files: { 'index.js': 'x' } };

const open: FakeRegistry[] = [];
const dirs: string[] = [];
async function start(pkgs: FakePkg[], o?: Parameters<typeof startFakeRegistry>[1]): Promise<FakeRegistry> {
  const r = await startFakeRegistry(pkgs, o);
  open.push(r);
  return r;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((r) => r.close()));
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const cfgFor = (registry: string, extra: string[] = []) =>
  loadRegistryConfig({ files: { npmrc: [[`registry=${registry}`, ...extra].join('\n')] }, env: {} });
const hostKey = (r: FakeRegistry) => `//${new URL(r.url).host}/`;

const delays: number[] = [];
const sleep = async (ms: number): Promise<void> => {
  delays.push(ms);
};
function client(r: FakeRegistry, o: ClientOptions = {}, extra: string[] = []) {
  delays.length = 0;
  return createRegistryClient(cfgFor(r.url, extra), { sleep, ...o });
}
function memCache(): Cache & { store: Map<string, Uint8Array> } {
  const store = new Map<string, Uint8Array>();
  return { store, get: async (k) => store.get(k), put: async (k, d) => void store.set(k, d) };
}
const errOf = async (p: Promise<unknown>): Promise<RegistryError> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof RegistryError) return e;
    throw e;
  }
  throw new Error('expected rejection');
};
const errCode = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof RegistryError) return e.code;
    throw e;
  }
  return 'resolved';
};

describe('manifest', () => {
  it('fetches a scoped package using @scope%2fname', async () => {
    const r = await start([pkgA]);
    const m = await client(r).manifest('@kitty-fixture/a', '1.0.0');
    expect(r.requests).toEqual([{ method: 'GET', path: '/@kitty-fixture%2Fa/1.0.0', hasAuth: false }]);
    expect(m).toMatchObject({ name: '@kitty-fixture/a', version: '1.0.0', gypfile: true, scripts: { postinstall: 'node setup.js' } });
    expect(m.dist?.tarball).toMatch(/\/-\/a-1\.0\.0\.tgz$/);
    expect(m.dist?.integrity).toMatch(/^sha512-/);
  });

  it('rejects a response for a different name or version as not-found', async () => {
    const r = await start([pkgA]);
    for (const body of [{ name: '@kitty-fixture/x', version: '1.0.0' }, { name: '@kitty-fixture/a', version: '9.9.9' }, ['x'], 'str']) {
      const f = (async () => new Response(JSON.stringify(body))) as typeof fetch;
      expect(await errCode(client(r, { fetch: f }).manifest('@kitty-fixture/a', '1.0.0'))).toBe('not-found');
    }
    const bad = (async () => new Response('not json')) as typeof fetch;
    expect(await errCode(client(r, { fetch: bad }).manifest('@kitty-fixture/a', '1.0.0'))).toBe('not-found');
  });

  it('maps 404 to not-found and 401/403 to auth without retrying', async () => {
    const r = await start([pkgA], { requireToken: 'fake-token-1' });
    const c = client(r);
    expect(await errCode(c.manifest('@kitty-fixture/a', '1.0.0'))).toBe('auth');
    expect(r.requests).toHaveLength(1);
    expect(delays).toEqual([]);
    const f403 = (async () => new Response('', { status: 403 })) as typeof fetch;
    expect(await errCode(client(r, { fetch: f403 }).manifest('@kitty-fixture/a', '1.0.0'))).toBe('auth');
    const r2 = await start([pkgA]);
    expect(await errCode(client(r2).manifest('@kitty-fixture/zzz', '1.0.0'))).toBe('not-found');
    expect(r2.requests).toHaveLength(1);
  });

  it('names unset env vars on auth failure but never a token', async () => {
    const r = await start([pkgA], { requireToken: 'fake-token-1' });
    const cfg = loadRegistryConfig({ files: { npmrc: [`registry=${r.url}\n${hostKey(r)}:_authToken=\${NPM_TOKEN}`] }, env: {} });
    const e = await createRegistryClient(cfg, { sleep }).manifest('@kitty-fixture/a', '1.0.0').catch((x: unknown) => x);
    expect((e as RegistryError).message).toContain('NPM_TOKEN');
  });
});

describe('tarball', () => {
  it('returns verified bytes', async () => {
    const r = await start([pkgA]);
    const c = client(r);
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    const bytes = await c.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity);
    expect(bytes.length).toBeGreaterThan(100);
  });

  it('rejects corrupt bytes with integrity, and caches nothing', async () => {
    const r = await start([{ ...pkgA, corruptTarball: true }]);
    const cache = memCache();
    const c = client(r, { cache });
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    expect(await errCode(c.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity))).toBe('integrity');
    expect([...cache.store.keys()]).not.toContain(m.dist!.integrity);
  });

  it('requires an integrity value, even offline', async () => {
    const r = await start([pkgA]);
    const c = client(r, { offline: true });
    const e = await errOf(c.tarball('x', `${r.url}-/a.tgz`, undefined));
    expect(e.code).toBe('integrity');
    expect(e.message).toBe('no integrity available');
    expect(r.requests).toEqual([]);
  });
});

describe('retries', () => {
  it('retries 503 with exponential backoff', async () => {
    const r = await start([pkgA], { failFirst: 2 });
    await client(r).manifest('@kitty-fixture/a', '1.0.0');
    expect(r.requests).toHaveLength(3);
    expect(delays).toEqual([200, 400]);
  });

  it('gives up after `retries` retries with a network error', async () => {
    const r = await start([pkgA], { failFirst: 99, status: 500 });
    expect(await errCode(client(r).manifest('@kitty-fixture/a', '1.0.0'))).toBe('network');
    expect(r.requests).toHaveLength(4);
    expect(delays).toEqual([200, 400, 800]);
  });

  it('honours numeric Retry-After, capped at 30s', async () => {
    const r = await start([pkgA], { failFirst: 1, status: 429, failHeaders: { 'retry-after': '2' } });
    await client(r).manifest('@kitty-fixture/a', '1.0.0');
    expect(delays).toEqual([2000]);
    const r2 = await start([pkgA], { failFirst: 1, status: 429, failHeaders: { 'retry-after': '9999' } });
    await client(r2).manifest('@kitty-fixture/a', '1.0.0');
    expect(delays).toEqual([30000]);
  });

  it('retries thrown network errors', async () => {
    const r = await start([pkgA]);
    let n = 0;
    const flaky = ((u: string, i: RequestInit) => (n++ < 1 ? Promise.reject(new Error('ECONNRESET')) : fetch(u, i))) as typeof fetch;
    await client(r, { fetch: flaky }).manifest('@kitty-fixture/a', '1.0.0');
    expect(n).toBe(2);
  });
});

describe('credentials', () => {
  it('sends the token to the registry origin when the key matches', async () => {
    const r = await start([pkgA], { requireToken: 'fake-token-1' });
    const c = client(r, {}, [`${hostKey(r)}:_authToken=fake-token-1`]);
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    await c.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity);
    expect(r.requests.map((q) => q.hasAuth)).toEqual([true, true]);
  });

  it('sends nothing when no key matches', async () => {
    const r = await start([pkgA]);
    await client(r, {}, ['//other.example/:_authToken=fake-token-1']).manifest('@kitty-fixture/a', '1.0.0');
    expect(r.requests[0]?.hasAuth).toBe(false);
  });

  it('never sends the header to a tarball on another origin, even with a token for it', async () => {
    const cdn = await start([pkgA]);
    const reg = await start([pkgA], { tarballBase: cdn.url });
    // Registering the CDN as a scope registry makes config willing to send it a token over http.
    const c = client(reg, {}, [`@elsewhere:registry=${cdn.url}`, `${hostKey(reg)}:_authToken=fake-token-1`, `${hostKey(cdn)}:_authToken=fake-token-2`]);
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    expect(m.dist!.tarball.startsWith(cdn.url)).toBe(true);
    await c.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity);
    expect(reg.requests.map((q) => q.hasAuth)).toEqual([true]);
    expect(cdn.requests).toHaveLength(1);
    expect(cdn.requests[0]?.hasAuth).toBe(false);
  });

  it('drops the header on a cross-origin redirect', async () => {
    const cdn = await start([pkgA]);
    const reg = await start([{ ...pkgA, tarballRedirect: `${cdn.url}-/a-1.0.0.tgz` }]);
    const c = client(reg, {}, [`@elsewhere:registry=${cdn.url}`, `${hostKey(reg)}:_authToken=fake-token-1`, `${hostKey(cdn)}:_authToken=fake-token-2`]);
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    // The advertised integrity is for the same bytes the CDN serves.
    await c.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity);
    expect(reg.requests.map((q) => q.hasAuth)).toEqual([true, true]);
    expect(cdn.requests.map((q) => q.hasAuth)).toEqual([false]);
  });

  it('does not send a registry-A token to a URL on registry B for a package of registry A', async () => {
    const b = await start([pkgA]);
    const a = await start([]);
    const c = client(a, {}, [`@elsewhere:registry=${b.url}`, `${hostKey(a)}:_authToken=fake-token-1`, `${hostKey(b)}:_authToken=fake-token-2`]);
    const m = await client(b).manifest('@kitty-fixture/a', '1.0.0');
    await c.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity);
    expect(b.requests.map((q) => q.hasAuth)).toEqual([false, false]);
  });

  it('refuses non-http(s) URLs and embedded credentials', async () => {
    const r = await start([pkgA]);
    const c = client(r);
    for (const u of ['file:///etc/passwd', 'ftp://example.com/x.tgz', 'data:text/plain,hi', 'nonsense', 'https://u:p@example.com/x.tgz']) {
      expect(await errCode(c.tarball('x', u, 'sha512-AAAA'))).toBe('network');
    }
    expect(r.requests).toEqual([]);
  });

  it('stops after 5 redirects', async () => {
    const r = await start([pkgA]);
    let n = 0;
    const loop = (async () => new Response('', { status: 302, headers: { location: `${r.url}hop${n++}` } })) as typeof fetch;
    expect(await errCode(client(r, { fetch: loop }).tarball('x', `${r.url}x.tgz`, 'sha512-AAAA'))).toBe('network');
    expect(n).toBe(6);
  });
});

describe('caching and offline', () => {
  it('serves repeated calls from cache', async () => {
    const r = await start([pkgA]);
    const c = client(r, { cache: memCache() });
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    await c.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity);
    const n = r.requests.length;
    expect(await c.manifest('@kitty-fixture/a', '1.0.0')).toEqual(m);
    await c.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity);
    expect(r.requests).toHaveLength(n);
  });

  it('re-verifies cache hits and refetches over a poisoned entry', async () => {
    const r = await start([pkgA]);
    const cache = memCache();
    const c = client(r, { cache });
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    const integrity = m.dist!.integrity!;
    cache.store.set(integrity, new Uint8Array([1, 2, 3]));
    const n = r.requests.length;
    const bytes = await c.tarball('@kitty-fixture/a', m.dist!.tarball, integrity);
    expect(bytes.length).toBeGreaterThan(3);
    expect(r.requests).toHaveLength(n + 1);
    expect(cache.store.get(integrity)).toEqual(bytes);
  });

  it('ignores a poisoned manifest cache entry', async () => {
    const r = await start([pkgA]);
    const cache = memCache();
    const c = client(r, { cache });
    await c.manifest('@kitty-fixture/a', '1.0.0');
    const key = [...cache.store.keys()][0]!;
    cache.store.set(key, new TextEncoder().encode('{"name":"@kitty-fixture/a","version":"6.6.6"}'));
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    expect(m.version).toBe('1.0.0');
  });

  it('offline: warm cache works, cold cache gives code offline', async () => {
    const r = await start([pkgA]);
    const cache = memCache();
    const m = await client(r, { cache }).manifest('@kitty-fixture/a', '1.0.0');
    const bytes = await client(r, { cache }).tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity);
    const n = r.requests.length;
    const off = client(r, { cache, offline: true });
    expect(await off.manifest('@kitty-fixture/a', '1.0.0')).toEqual(m);
    expect(await off.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity)).toEqual(bytes);
    const cold = client(r, { cache: memCache(), offline: true });
    expect(await errCode(cold.manifest('@kitty-fixture/a', '1.0.0'))).toBe('offline');
    expect(await errCode(cold.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity))).toBe('offline');
    expect(r.requests).toHaveLength(n);
  });

  it('survives a failing cache', async () => {
    const r = await start([pkgA]);
    const bad: Cache = { get: async () => Promise.reject(new Error('x')), put: async () => Promise.reject(new Error('y')) };
    expect((await client(r, { cache: bad }).manifest('@kitty-fixture/a', '1.0.0')).name).toBe('@kitty-fixture/a');
  });
});

describe('limits', () => {
  it('aborts oversized manifests and tarballs', async () => {
    const r = await start([pkgA]);
    const e = await errOf(client(r, { maxManifestBytes: 20 }).manifest('@kitty-fixture/a', '1.0.0'));
    expect(e.code).toBe('network');
    expect(e.message).toMatch(/too large/);
    const m = await client(r).manifest('@kitty-fixture/a', '1.0.0');
    const t = client(r, { maxTarballBytes: 50 });
    expect(await errCode(t.tarball('@kitty-fixture/a', m.dist!.tarball, m.dist!.integrity))).toBe('network');
  });

  it('aborts a stream that exceeds the cap without a content-length', async () => {
    const r = await start([]);
    const big = (async () =>
      new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1000)) }))) as typeof fetch;
    const e = await errOf(client(r, { fetch: big, maxTarballBytes: 5000 }).tarball('x', `${r.url}x.tgz`, 'sha512-AAAA'));
    expect(e.code).toBe('network');
    expect(e.message).toMatch(/too large/);
  });

  it('limits concurrency across calls', async () => {
    const r = await start([]);
    let active = 0;
    let max = 0;
    const slow = (async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((res) => setTimeout(res, 10));
      active--;
      return new Response(JSON.stringify({ name: 'n', version: '1.0.0' }));
    }) as typeof fetch;
    const c = client(r, { fetch: slow, concurrency: 2 });
    await Promise.all(Array.from({ length: 7 }, () => c.manifest('n', '1.0.0')));
    expect(max).toBe(2);
    const d = client(r, { fetch: slow });
    max = 0;
    await Promise.all(Array.from({ length: 20 }, () => d.manifest('n', '1.0.0')));
    expect(max).toBe(8);
  });
});

describe('timeouts', () => {
  it('times out a server that never sends headers, then gives up', async () => {
    const r = await start([pkgA], { stall: 'headers' });
    const e = await errOf(client(r, { timeoutMs: 50, retries: 1 }).manifest('@kitty-fixture/a', '1.0.0'));
    expect(e.code).toBe('network');
    expect(e.message).toContain('timed out');
    expect(r.requests).toHaveLength(2);
  });

  it('times out a body that trickles past the total deadline', async () => {
    const r = await start([pkgA], { stall: 'body' });
    const e = await errOf(client(r, { totalTimeoutMs: 300, retries: 0 }).manifest('@kitty-fixture/a', '1.0.0'));
    expect(e.code).toBe('network');
    expect(e.message).toContain('timed out');
  });

  it('does not time out a prompt response', async () => {
    const r = await start([pkgA]);
    await client(r, { timeoutMs: 5000, totalTimeoutMs: 5000 }).manifest('@kitty-fixture/a', '1.0.0');
  });
});

describe('input validation', () => {
  it('rejects odd names and versions before any request', async () => {
    const r = await start([pkgA]);
    const c = client(r);
    for (const n of ['..', '.', '.x', '_x', 'a/b', '@s', '@s/', '@s/a/b', 'a b', '../x', '', 'a%2f']) {
      expect(await errCode(c.manifest(n, '1.0.0'))).toBe('not-found');
    }
    for (const v of ['', '../1', '1/2', '1..2']) expect(await errCode(c.manifest('x', v))).toBe('not-found');
    expect(r.requests).toEqual([]);
  });

  it('rejects an integrity string without a supported algorithm before downloading', async () => {
    const r = await start([pkgA]);
    const c = client(r);
    for (const i of ['', 'md5-AAAA', 'garbage', 'sha512-']) {
      expect(await errCode(c.tarball('x', `${r.url}-/a.tgz`, i))).toBe('integrity');
    }
    expect(r.requests).toEqual([]);
  });

  it('R105: rejects an integrity with a token of another algorithm, options or upper case before downloading', async () => {
    const r = await start([pkgA]);
    const c = client(r);
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    const good = m.dist!.integrity!;
    const before = r.requests.length;
    for (const i of [`${good} sha224-${'A'.repeat(38)}==`, `${good}?opt`, good.replace('sha512-', 'SHA512-'), `${good} md5-AAAAAAAAAAAAAAAAAAAAAA==`]) {
      expect(await errCode(c.tarball('@kitty-fixture/a', m.dist!.tarball, i)), i).toBe('integrity');
    }
    expect(r.requests.length).toBe(before);
  });

  it('C1: rejects an integrity with two distinct digests for one algorithm before downloading', async () => {
    const r = await start([pkgA]);
    const c = client(r);
    const m = await c.manifest('@kitty-fixture/a', '1.0.0');
    const good = m.dist!.integrity!;
    const before = r.requests.length;
    const e = await c.tarball('@kitty-fixture/a', m.dist!.tarball, `${good} sha512-${'A'.repeat(86)}==`).then(
      () => undefined,
      (x: unknown) => x as RegistryError,
    );
    expect(e?.code).toBe('integrity');
    expect(e?.message).toMatch(/more than one digest/);
    expect(r.requests.length).toBe(before);
  });
});

describe('fs cache', () => {
  it('treats an oversized cache file as a miss and removes it', async () => {
    const base = await mkdtemp(join(tmpdir(), 'kitty-cache-'));
    dirs.push(base);
    const c = createFsCache(base, 4);
    await c.put('k', new Uint8Array(10));
    expect(await c.get('k')).toBeUndefined();
    expect(await readdir(base)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    'treats a symlink (e.g. to /dev/zero), a directory or a non-file as a miss without hanging',
    async () => {
      const base = await mkdtemp(join(tmpdir(), 'kitty-cache-'));
      dirs.push(base);
      const c = createFsCache(base, 1024);
      await symlink('/dev/zero', join(base, sha256Hex('zero')));
      await writeFile(join(base, 'real'), new Uint8Array([1, 2]));
      await symlink(join(base, 'real'), join(base, sha256Hex('link')));
      await mkdir(join(base, sha256Hex('dir')));
      expect(await c.get('zero')).toBeUndefined();
      expect(await c.get('link')).toBeUndefined();
      expect(await c.get('dir')).toBeUndefined();
      execFileSync('mkfifo', [join(base, sha256Hex('fifo'))]);
      expect(await c.get('fifo')).toBeUndefined();
    },
    5000,
  );

  it('writes atomically under sha256(key), dir mode 0700, no temp leftovers', async () => {
    const base = await mkdtemp(join(tmpdir(), 'kitty-cache-'));
    dirs.push(base);
    const dir = join(base, 'sub', 'scriptkitty');
    const c = createFsCache(dir);
    expect(await c.get('k')).toBeUndefined();
    await c.put('k', new Uint8Array([1, 2, 3]));
    await c.put('k', new Uint8Array([4, 5]));
    expect([...(await c.get('k'))!]).toEqual([4, 5]);
    expect(await readdir(dir)).toEqual([sha256Hex('k')]);
    if (process.platform !== 'win32') expect((await stat(dir)).mode & 0o777).toBe(0o700);
  });

  it('computes the default dir', () => {
    expect(defaultCacheDir({ XDG_CACHE_HOME: '/x/c' })).toBe(join('/x/c', 'scriptkitty'));
    expect(defaultCacheDir({ XDG_CACHE_HOME: '' })).toMatch(/\.cache[\\/]scriptkitty$/);
    expect(defaultCacheDir({})).toMatch(/\.cache[\\/]scriptkitty$/);
  });
});
