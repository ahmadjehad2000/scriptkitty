#!/usr/bin/env node
// A tiny fake npm registry for the demo. It serves only the tarballs in demo/fixture/registry, on 127.0.0.1.
//
//   node demo/serve.mjs            # listens on 127.0.0.1:14873, the address the demo lockfiles name
//   node demo/serve.mjs --port 0   # any free port; prints the URL
//
// Each manifest is derived from the package.json inside its tarball, and its integrity from the tarball bytes, so
// the committed .tgz files are the only source of truth. Nothing here installs a package or runs package code.
// No dependencies: Node.js 20+ builtins only.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const DEMO_PORT = 14873;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), 'fixture', 'registry');

/** The text of `package/package.json` in a gzipped ustar archive. */
function packageJsonOf(tgz) {
  const tar = gunzipSync(tgz);
  for (let off = 0; off + 512 <= tar.length; ) {
    const name = tar.subarray(off, off + 100).toString('utf8').replace(/\0.*$/s, '');
    if (name === '') break;
    const size = parseInt(tar.subarray(off + 124, off + 136).toString('utf8').replace(/\0.*$/s, '').trim(), 8);
    if (name === 'package/package.json') return tar.subarray(off + 512, off + 512 + size).toString('utf8');
    off += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error('no package/package.json in tarball');
}

/** Every `<scope>/<name>/<name>-<version>.tgz` under the fixture registry, read once at startup. */
function loadPackages() {
  const pkgs = [];
  for (const scope of readdirSync(ROOT)) {
    for (const base of readdirSync(join(ROOT, scope))) {
      for (const file of readdirSync(join(ROOT, scope, base))) {
        if (!file.endsWith('.tgz')) continue;
        const tgz = readFileSync(join(ROOT, scope, base, file));
        const pj = JSON.parse(packageJsonOf(tgz));
        pkgs.push({ name: pj.name, version: pj.version, file, tgz, pj, integrity: `sha512-${createHash('sha512').update(tgz).digest('base64')}` });
      }
    }
  }
  return pkgs;
}

/** Start the registry; resolves to `{ url, close }`. */
export function startDemoRegistry({ port = DEMO_PORT } = {}) {
  const pkgs = loadPackages();
  let url = '';
  const manifest = (p) => ({ ...p.pj, dist: { tarball: `${url}${p.name}/-/${p.file}`, integrity: p.integrity } });
  const server = createServer((req, res) => {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type });
      res.end(body);
    };
    // `/@scope%2fname[/version | /-/file.tgz]`, or the same with a literal slash
    const segs = decodeURIComponent((req.url ?? '/').split('?')[0]).split('/').filter((s) => s !== '');
    const nameLen = segs[0]?.startsWith('@') ? 2 : 1;
    const name = segs.slice(0, nameLen).join('/');
    const rest = segs.slice(nameLen);
    const versions = pkgs.filter((p) => p.name === name);
    if (req.method !== 'GET' || versions.length === 0) return send(404, '{"error":"not found"}');
    if (rest.length === 0) {
      const all = Object.fromEntries(versions.map((p) => [p.version, manifest(p)]));
      const latest = versions.map((p) => p.version).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
      return send(200, JSON.stringify({ name, 'dist-tags': { latest }, versions: all }));
    }
    if (rest.length === 1) {
      const p = versions.find((x) => x.version === rest[0]);
      return p === undefined ? send(404, '{"error":"not found"}') : send(200, JSON.stringify(manifest(p)));
    }
    if (rest.length === 2 && rest[0] === '-') {
      const p = versions.find((x) => x.file === rest[1]);
      return p === undefined ? send(404, '{"error":"not found"}') : send(200, p.tgz, 'application/octet-stream');
    }
    return send(404, '{"error":"not found"}');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      url = `http://127.0.0.1:${server.address().port}/`;
      resolve({
        url,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--port');
  const r = await startDemoRegistry(i > 0 ? { port: Number(process.argv[i + 1]) } : {});
  process.stderr.write(`demo registry on ${r.url}\n`);
}
