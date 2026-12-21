import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeTarGz, type RawEntry } from '../helpers/tar-write.js';

export interface FakePkg {
  name: string;
  version: string;
  scripts?: Record<string, string>;
  gypfile?: boolean;
  files: Record<string, string>;
  /** Serve tarball bytes that do not match the advertised integrity. */
  corruptTarball?: boolean;
  /** Respond to the tarball request with a 302 to this absolute URL. */
  tarballRedirect?: string;
  /** Scripts the manifest advertises instead of `scripts` (the tarball keeps `scripts`). */
  advertisedScripts?: Record<string, string>;
  /** Raw tarball `package.json` text, replacing the generated one. */
  packageJsonRaw?: string;
  /** Extra raw entries appended to the tarball (e.g. a symlink). */
  extraEntries?: RawEntry[];
  /** Advertise `dist.tarball` without `dist.integrity`. */
  omitManifestIntegrity?: boolean;
  /** Extra package.json fields (dependencies, bin, os, ...) in both the manifest and the tarball. */
  fields?: Record<string, unknown>;
  /** Advertise exactly this `dist.tarball` (another host; nothing is served there). */
  tarballUrl?: string;
}

export interface FakeOpts {
  /** The first N requests answered with `status` (default 503). */
  failFirst?: number;
  status?: number;
  /** Require `Authorization: Bearer <token>`; otherwise 401. */
  requireToken?: string;
  /** Advertise `dist.tarball` under this base URL (with trailing slash) instead of our own. */
  tarballBase?: string;
  /** Advertise `dist.tarball` in the npm registry layout `<base><name>/-/<basename>-<version>.tgz`. */
  registryLayout?: boolean;
  /** Extra headers on failFirst responses, e.g. Retry-After. */
  failHeaders?: Record<string, string>;
  /** 'headers': accept and never respond. 'body': send headers, then 1 byte per 100ms. */
  stall?: 'headers' | 'body';
}

export interface FakeRequest {
  method: string;
  path: string;
  /** Whether an Authorization header was present; the value is never recorded. */
  hasAuth: boolean;
}

export interface FakeRegistry {
  /** Base URL with trailing slash, 127.0.0.1 on an ephemeral port. */
  url: string;
  /** Tarball URL and SRI of the (uncorrupted) tarball for a served package. */
  dist(name: string, version: string): { tarball: string; integrity: string };
  requests: FakeRequest[];
  /** The bytes a GET of this tarball path is answered with (either layout), or undefined. */
  served(path: string): Uint8Array | undefined;
  close(): Promise<void>;
}

interface Built {
  pkg: FakePkg;
  tgz: Uint8Array;
  integrity: string;
  file: string;
}

function build(pkg: FakePkg): Built {
  const pj: Record<string, unknown> = { ...pkg.fields, name: pkg.name, version: pkg.version };
  if (pkg.scripts !== undefined) pj['scripts'] = pkg.scripts;
  if (pkg.gypfile !== undefined) pj['gypfile'] = pkg.gypfile;
  const good = writeTarGz(
    { 'package.json': pkg.packageJsonRaw ?? JSON.stringify(pj), ...pkg.files },
    pkg.extraEntries !== undefined ? { extraEntries: pkg.extraEntries } : {},
  );
  const integrity = `sha512-${createHash('sha512').update(good).digest('base64')}`;
  const tgz = pkg.corruptTarball === true ? writeTarGz({ 'package.json': '{"tampered":true}' }) : good;
  const base = pkg.name.includes('/') ? pkg.name.slice(pkg.name.indexOf('/') + 1) : pkg.name;
  return { pkg, tgz, integrity, file: `${base}-${pkg.version}.tgz` };
}

/** Order of `x.y.z[-pre]` versions by their numeric parts (enough for the fixtures' versions). */
function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function startFakeRegistry(pkgs: FakePkg[], opts: FakeOpts = {}): Promise<FakeRegistry> {
  const built = pkgs.map(build);
  const requests: FakeRequest[] = [];
  let failures = opts.failFirst ?? 0;
  let base = '';
  const tarballUrl = (b: Built): string =>
    b.pkg.tarballUrl ??
    (opts.registryLayout === true ? `${opts.tarballBase ?? base}${b.pkg.name}/-/${b.file}` : `${opts.tarballBase ?? base}-/${b.file}`);

  const manifestOf = (b: Built): Record<string, unknown> => {
    const m: Record<string, unknown> = { ...b.pkg.fields, name: b.pkg.name, version: b.pkg.version };
    const scripts = b.pkg.advertisedScripts ?? b.pkg.scripts;
    if (scripts !== undefined) m['scripts'] = scripts;
    if (b.pkg.gypfile !== undefined) m['gypfile'] = b.pkg.gypfile;
    m['dist'] = { tarball: tarballUrl(b) };
    if (b.pkg.omitManifestIntegrity !== true) (m['dist'] as Record<string, string>)['integrity'] = b.integrity;
    return m;
  };

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    const path = req.url ?? '/';
    requests.push({ method: req.method ?? 'GET', path, hasAuth: req.headers.authorization !== undefined });
    const send = (code: number, body: string | Uint8Array, type = 'application/json', headers: Record<string, string> = {}): void => {
      res.writeHead(code, { 'content-type': type, ...headers });
      res.end(body);
    };
    if (opts.stall === 'headers') return;
    if (opts.stall === 'body') {
      res.writeHead(200, { 'content-type': 'application/json' });
      const t = setInterval(() => res.write(' '), 100);
      res.on('close', () => clearInterval(t));
      return;
    }
    if (failures > 0) {
      failures--;
      send(opts.status ?? 503, '{"error":"unavailable"}', 'application/json', opts.failHeaders);
      return;
    }
    if (opts.requireToken !== undefined && req.headers.authorization !== `Bearer ${opts.requireToken}`) {
      send(401, '{"error":"unauthorized"}');
      return;
    }
    const segs = path.split('?')[0]!.split('/').filter((s) => s !== '');
    if (segs[0] === '-' && segs.length === 2) {
      const b = built.find((x) => x.file === segs[1]);
      if (b === undefined) return send(404, '{"error":"not found"}');
      if (b.pkg.tarballRedirect !== undefined) return send(302, '', 'text/plain', { location: b.pkg.tarballRedirect });
      return send(200, b.tgz, 'application/octet-stream');
    }
    // Scoped names arrive as `@scope%2fname`; tolerate `@scope/name` too.
    let name = decodeURIComponent(segs[0] ?? '');
    let rest = segs.slice(1);
    if (name.startsWith('@') && !name.includes('/') && rest.length > 0) {
      name = `${name}/${decodeURIComponent(rest[0]!)}`;
      rest = rest.slice(1);
    }
    const versions = built.filter((x) => x.pkg.name === name);
    if (versions.length === 0) return send(404, '{"error":"not found"}');
    // Registry-layout tarball URL `/<name>/-/<file>` (as yarn.lock `resolved` writes it).
    if (rest.length === 2 && rest[0] === '-') {
      const b = versions.find((x) => x.file === rest[1]);
      if (b === undefined) return send(404, '{"error":"not found"}');
      return send(200, b.tgz, 'application/octet-stream');
    }
    if (rest.length === 0) {
      const map: Record<string, unknown> = {};
      for (const b of versions) map[b.pkg.version] = manifestOf(b);
      // pnpm reads dist-tags.latest of every packument it resolves from
      const latest = versions.map((b) => b.pkg.version).sort(compareVersions).at(-1)!;
      return send(200, JSON.stringify({ name, 'dist-tags': { latest }, versions: map }));
    }
    const hit = versions.find((x) => x.pkg.version === decodeURIComponent(rest[0]!));
    if (hit === undefined) return send(404, '{"error":"not found"}');
    return send(200, JSON.stringify(manifestOf(hit)));
  };

  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    url: base,
    dist(name, version) {
      const b = built.find((x) => x.pkg.name === name && x.pkg.version === version);
      if (b === undefined) throw new Error(`fake registry does not serve ${name}@${version}`);
      return { tarball: tarballUrl(b), integrity: b.integrity };
    },
    requests,
    served(path) {
      const segs = path.split('?')[0]!.split('/').filter((x) => x !== '');
      const file = segs.at(-1);
      if (segs.at(-2) !== '-') return undefined;
      const name = segs.slice(0, -2).map((x) => decodeURIComponent(x)).join('/');
      return built.find((b) => b.file === file && (name === '' || b.pkg.name === name))?.tgz;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((e) => (e ? reject(e) : resolve()));
      }),
  };
}
