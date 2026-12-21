import type { Cache } from './cache.js';
import type { RegistryConfig } from './config.js';
import { hasSri, sriConflict, sriProblem, verifySri } from './integrity.js';

export interface Manifest {
  name: string;
  version: string;
  scripts?: Record<string, string>;
  gypfile?: boolean;
  /** R76: the registry's own "this version has install scripts" flag (abbreviated manifests carry it alone). */
  hasInstallScript?: boolean;
  dist?: { tarball: string; integrity?: string };
}

export type RegistryErrorCode = 'offline' | 'not-found' | 'auth' | 'integrity' | 'network';

export class RegistryError extends Error {
  readonly code: RegistryErrorCode;
  constructor(code: RegistryErrorCode, message: string) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
  }
}

export interface RegistryClient {
  manifest(name: string, version: string): Promise<Manifest>;
  /** `name` selects the registry whose origin may receive credentials; `url` may come from an untrusted lockfile. */
  tarball(name: string, url: string, integrity: string | undefined): Promise<Uint8Array>;
  /** The registry (base URL, trailing slash) manifests for `name` come from (R57 compares it to the PM's). */
  registryFor(name: string): string;
}

export interface ClientOptions {
  fetch?: typeof fetch;
  cache?: Cache;
  concurrency?: number;
  retries?: number;
  offline?: boolean;
  sleep?: (ms: number) => Promise<void>;
  maxManifestBytes?: number;
  maxTarballBytes?: number;
  /** Per attempt: time allowed until response headers arrive (default 30s). */
  timeoutMs?: number;
  /** Per attempt: total deadline including the body (default 120s). */
  totalTimeoutMs?: number;
}

const MAX_MANIFEST = 10 * 1024 * 1024;
const MAX_TARBALL = 200 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_RETRY_AFTER_MS = 30_000;

/** Failure that is worth another attempt. */
class Retryable extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

class Semaphore {
  private active = 0;
  private waiters: Array<() => void> = [];
  constructor(private readonly limit: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((r) => this.waiters.push(r));
    else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.waiters.shift();
      if (next !== undefined) next();
      else this.active--;
    }
  }
}

const NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** Never echo credentials or query strings: origin + path only. */
function describe(u: URL): string {
  return `${u.origin}${u.pathname}`;
}

function parseHttpUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new RegistryError('network', 'invalid URL');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new RegistryError('network', `unsupported URL scheme ${u.protocol}`);
  }
  if (u.username !== '' || u.password !== '') {
    throw new RegistryError('network', `refusing URL with embedded credentials (${describe(u)})`);
  }
  return u;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function retryAfter(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (h === null || !/^\d+$/.test(h.trim())) return undefined;
  return Math.min(Number(h.trim()) * 1000, MAX_RETRY_AFTER_MS);
}

async function readCapped(res: Response, max: number, what: string, timedOut: () => boolean): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel();
    throw new RegistryError('network', `${what} too large (declared ${declared} bytes, limit ${max})`);
  }
  if (res.body === null) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    try {
      step = await reader.read();
    } catch (e) {
      if (timedOut()) throw new Retryable(`reading ${what} timed out`);
      throw new Retryable(`error reading ${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (step.done) break;
    total += step.value.length;
    if (total > max) {
      await reader.cancel();
      throw new RegistryError('network', `${what} too large (over ${max} bytes)`);
    }
    chunks.push(step.value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function createRegistryClient(cfg: RegistryConfig, opts: ClientOptions = {}): RegistryClient {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const retries = opts.retries ?? 3;
  const sem = new Semaphore(Math.max(1, opts.concurrency ?? 8));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxManifest = opts.maxManifestBytes ?? MAX_MANIFEST;
  const maxTarball = opts.maxTarballBytes ?? MAX_TARBALL;
  const cache = opts.cache;
  const headerTimeout = opts.timeoutMs ?? 30_000;
  const totalTimeout = opts.totalTimeoutMs ?? 120_000;

  /** One attempt, following redirects by hand so credentials never leave the registry's origin. */
  async function attempt(name: string, start: URL, max: number, what: string): Promise<Uint8Array> {
    const ctl = new AbortController();
    let timedOut = false;
    const abort = (): void => {
      timedOut = true;
      ctl.abort();
    };
    const total = setTimeout(abort, totalTimeout);
    let headerTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await attemptInner(name, start, max, what, ctl.signal, () => timedOut, (on) => {
        clearTimeout(headerTimer);
        headerTimer = on ? setTimeout(abort, headerTimeout) : undefined;
      });
    } finally {
      clearTimeout(total);
      clearTimeout(headerTimer);
    }
  }

  async function attemptInner(
    name: string,
    start: URL,
    max: number,
    what: string,
    signal: AbortSignal,
    timedOut: () => boolean,
    headerWatch: (on: boolean) => void,
  ): Promise<Uint8Array> {
    const registryOrigin = parseHttpUrl(cfg.registryFor(name)).origin;
    let cur = start;
    for (let hop = 0; ; hop++) {
      const headers: Record<string, string> = { accept: '*/*' };
      if (cur.origin === registryOrigin) {
        const auth = cfg.authHeaderFor(cur.href);
        if (auth !== undefined) headers['authorization'] = auth;
      }
      let res: Response;
      try {
        headerWatch(true);
        res = await doFetch(cur.href, { headers, redirect: 'manual', signal });
        headerWatch(false);
      } catch (e) {
        headerWatch(false);
        if (timedOut()) throw new Retryable(`request to ${describe(cur)} timed out`);
        throw new Retryable(`request to ${describe(cur)} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      const s = res.status;
      if (s >= 300 && s < 400 && s !== 304) {
        const loc = res.headers.get('location');
        await res.body?.cancel();
        if (loc === null) throw new RegistryError('network', `redirect without location from ${describe(cur)}`);
        if (hop >= MAX_REDIRECTS) throw new RegistryError('network', `too many redirects fetching ${describe(start)}`);
        let next: URL;
        try {
          next = new URL(loc, cur);
        } catch {
          throw new RegistryError('network', `invalid redirect from ${describe(cur)}`);
        }
        cur = parseHttpUrl(next.href);
        continue;
      }
      if (s === 200) return readCapped(res, max, what, timedOut);
      await res.body?.cancel();
      if (s === 401 || s === 403) {
        const hint = cfg.missingEnv.length > 0 ? `; unset environment variables: ${cfg.missingEnv.join(', ')}` : '';
        throw new RegistryError('auth', `${s} from ${describe(cur)}${hint}`);
      }
      if (s === 404) throw new RegistryError('not-found', `404 from ${describe(cur)}`);
      if (s === 429 || s >= 500) throw new Retryable(`${s} from ${describe(cur)}`, retryAfter(res));
      throw new RegistryError('network', `unexpected status ${s} from ${describe(cur)}`);
    }
  }

  function fetchBytes(name: string, url: string, max: number, what: string): Promise<Uint8Array> {
    return sem.run(async () => {
      const u = parseHttpUrl(url);
      for (let n = 0; ; n++) {
        try {
          return await attempt(name, u, max, what);
        } catch (e) {
          if (!(e instanceof Retryable)) throw e;
          if (n >= retries) throw new RegistryError('network', `${e.message} (gave up after ${n + 1} attempts)`);
          await sleep(e.retryAfterMs ?? 200 * 2 ** n);
        }
      }
    });
  }

  async function cacheGet(key: string): Promise<Uint8Array | undefined> {
    try {
      return await cache?.get(key);
    } catch {
      return undefined;
    }
  }

  async function cachePut(key: string, data: Uint8Array): Promise<void> {
    try {
      await cache?.put(key, data);
    } catch {
      // The cache is an optimisation; a failed write must not fail the analysis.
    }
  }

  function parseManifest(bytes: Uint8Array, name: string, version: string): Manifest | undefined {
    let j: unknown;
    try {
      j = JSON.parse(decoder.decode(bytes));
    } catch {
      return undefined;
    }
    if (!isRecord(j) || j['name'] !== name || j['version'] !== version) return undefined;
    const m: Manifest = { name, version };
    const sc = j['scripts'];
    if (isRecord(sc)) {
      const scripts: Record<string, string> = {};
      for (const [k, v] of Object.entries(sc)) if (typeof v === 'string') scripts[k] = v;
      m.scripts = scripts;
    }
    if (typeof j['gypfile'] === 'boolean') m.gypfile = j['gypfile'];
    if (j['hasInstallScript'] === true) m.hasInstallScript = true;
    const d = j['dist'];
    if (isRecord(d) && typeof d['tarball'] === 'string') {
      m.dist = { tarball: d['tarball'] };
      if (typeof d['integrity'] === 'string') m.dist.integrity = d['integrity'];
    }
    return m;
  }

  return {
    registryFor: (name) => cfg.registryFor(name),
    /**
     * The result is a download-gating hint (does this package have a tarball, and
     * where), NOT trusted script data: the manifest is not integrity-verified.
     * Install scripts must be read from the verified tarball's package.json.
     */
    async manifest(name, version) {
      if (!NAME_RE.test(name) || name.length > 214 || version === '' || /[/\\]|\.\./.test(version)) {
        throw new RegistryError('not-found', 'invalid package name or version');
      }
      const registry = cfg.registryFor(name);
      const key = `${registry}|${name}|${version}`;
      const cached = await cacheGet(key);
      if (cached !== undefined) {
        const m = parseManifest(cached, name, version);
        if (m !== undefined) return m;
      }
      if (opts.offline === true) throw new RegistryError('offline', `${name}@${version} is not in the cache and offline mode is on`);
      const url = `${registry}${encodeURIComponent(name).replace(/^%40/, '@')}/${encodeURIComponent(version)}`;
      const bytes = await fetchBytes(name, url, maxManifest, `manifest for ${name}@${version}`);
      const m = parseManifest(bytes, name, version);
      if (m === undefined) throw new RegistryError('not-found', `registry returned no manifest for ${name}@${version}`);
      await cachePut(key, encoder.encode(JSON.stringify(m)));
      return m;
    },

    async tarball(name, url, integrity) {
      if (integrity === undefined || integrity === '') throw new RegistryError('integrity', 'no integrity available');
      // C1 (R104/R105): the same SRI rule as verifySri and the engine: two distinct digests for one algorithm, or any
      // token that is not a plain sha512/384/256/1 SRI, pin nothing
      if (sriConflict(integrity)) throw new RegistryError('integrity', 'integrity carries more than one digest for one algorithm');
      if (!hasSri(integrity)) throw new RegistryError('integrity', `integrity is not a plain SRI: ${sriProblem(integrity) ?? 'unsupported'}`);
      const cached = await cacheGet(integrity);
      if (cached !== undefined && verifySri(cached, integrity)) return cached;
      if (opts.offline === true) throw new RegistryError('offline', `tarball for ${name} is not in the cache and offline mode is on`);
      const bytes = await fetchBytes(name, url, maxTarball, `tarball for ${name}`);
      if (!verifySri(bytes, integrity)) throw new RegistryError('integrity', `integrity mismatch for ${name}`);
      await cachePut(integrity, bytes);
      return bytes;
    },
  };
}
