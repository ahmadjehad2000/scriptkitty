/**
 * Generates test/fixtures/deno/adapter/{deno.lock,deno.json,package.json,main.js,local/linked/package.json} with real
 * Deno 2.9.9 (the binary in env DENO, else `deno` on PATH): `deno install --lockfile-only` in a temp project whose
 * npm registry (NPM_CONFIG_REGISTRY) is the fake registry and whose JSR registry (JSR_URL) and one remote module
 * are served by a local server. Resolution only: packuments, JSR metadata and the remote module are fetched, no npm
 * tarball is downloaded and no script runs. Most packages advertise their tarball under https://registry.npmjs.org/
 * in the registry layout, which Deno writes as no `tarball` field (it rebuilds that URL on the configured
 * registry); `flat` advertises a URL off that layout (written as `tarball`).
 * Sources: registry entries with and without lifecycle scripts, a peer-dependency variant (`_` suffix), optional
 * and plain dependencies, deprecated/bin/os/cpu flags, an entry without integrity, an npm package linked through
 * deno.json `links`, a JSR package with an npm dependency and a remote module with an npm import.
 * Rewritten afterwards: the ephemeral ports (to 4873 and 4874).
 *
 * Regenerate: SCRIPTKITTY_REGEN_DENO=1 DENO=/path/to/deno npx vitest run test/unit/lockfile-deno.test.ts
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startFakeRegistry, type FakePkg } from '../../fake-registry/server.js';

const S = '@kitty-fixture/';
export const DENO_FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'adapter');
export const DENO_FIXTURE_NPM_PORT = '4873';
export const DENO_FIXTURE_JSR_PORT = '4874';
const NPMJS = 'https://registry.npmjs.org/';

/** The packages the fixture's fake registry serves. */
export const DENO_FIXTURE_PACKAGES: FakePkg[] = [
  { name: `${S}a`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } },
  {
    name: `${S}b`,
    version: '2.0.0',
    files: { 'b.js': 'b' },
    fields: { dependencies: { [`${S}c`]: '^3.0.0' }, bin: { 'kitty-b': 'b.js' }, deprecated: 'use c' },
  },
  { name: `${S}c`, version: '3.0.0', scripts: { preinstall: 'node c.js' }, files: { 'c.js': 'c' } },
  { name: `${S}opt`, version: '1.0.0', files: { 'i.js': '1' }, fields: { os: ['linux', 'darwin'], cpu: ['x64', 'arm64'] } },
  { name: `${S}peer`, version: '2.0.0', files: { 'i.js': 'p' } },
  {
    name: `${S}usespeer`,
    version: '1.0.0',
    scripts: { install: 'node u.js' },
    files: { 'u.js': 'u' },
    fields: { peerDependencies: { [`${S}peer`]: '*' }, optionalDependencies: { [`${S}opt`]: '1.0.0' } },
  },
  { name: `${S}noint`, version: '1.0.0', files: { 'i.js': 'n' }, omitManifestIntegrity: true },
  { name: `${S}flat`, version: '1.0.0', files: { 'i.js': 'f' }, tarballUrl: `${NPMJS}${S}flat/-/flat-latest.tgz` },
  { name: `${S}linked`, version: '4.0.0', files: { 'i.js': 'registry copy' } },
  { name: `${S}jdep`, version: '1.0.0', scripts: { postinstall: 'node j.js' }, files: { 'j.js': 'j' } },
  { name: `${S}rdep`, version: '1.0.0', files: { 'i.js': 'r' } },
];

/** The JSR package and the remote module the local server serves (by path). */
function jsrRoutes(): Record<string, string> {
  const mod = `import "npm:${S}jdep@1.0.0";\nexport const j = 1;\n`;
  const sha = createHash('sha256').update(mod).digest('hex');
  return {
    [`/${S}j/meta.json`]: JSON.stringify({ scope: 'kitty-fixture', name: 'j', latest: '1.0.0', versions: { '1.0.0': {} } }),
    [`/${S}j/1.0.0_meta.json`]: JSON.stringify({ manifest: { '/mod.ts': { size: mod.length, checksum: `sha256-${sha}` } }, exports: { '.': './mod.ts' } }),
    [`/${S}j/1.0.0/mod.ts`]: mod,
    '/remote.ts': `import "npm:${S}rdep@1.0.0";\nexport const r = 2;\n`,
  };
}

/**
 * The environment of the Deno child: none of the caller's npm or Deno config, its own HOME (USERPROFILE too, the
 * home Deno reads on Windows) and DENO_DIR.
 */
export function denoRegenEnv(dir: string, npmUrl: string, jsrUrl: string): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(?:npm_config_|deno_|jsr_|node_env$)/i.test(k)) continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: dir,
    USERPROFILE: dir,
    DENO_DIR: join(dir, '.deno-dir'),
    DENO_NO_UPDATE_CHECK: '1',
    NO_COLOR: '1',
    HTTP_PROXY: '',
    HTTPS_PROXY: '',
    http_proxy: '',
    https_proxy: '',
    NO_PROXY: '127.0.0.1',
    NPM_CONFIG_REGISTRY: npmUrl,
    JSR_URL: jsrUrl,
  };
}

export async function regenerateDenoFixture(): Promise<string> {
  const r = await startFakeRegistry(DENO_FIXTURE_PACKAGES, { registryLayout: true, tarballBase: NPMJS });
  const routes = jsrRoutes();
  const jsr = createServer((req, res) => {
    const body = routes[(req.url ?? '/').split('?')[0]!];
    if (body === undefined) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': req.url?.endsWith('.ts') ? 'application/typescript' : 'application/json' });
    res.end(body);
  });
  await new Promise<void>((resolve) => jsr.listen(0, '127.0.0.1', resolve));
  const jsrUrl = `http://127.0.0.1:${(jsr.address() as AddressInfo).port}/`;
  const dir = mkdtempSync(join(tmpdir(), 'kitty-deno-'));
  const run = promisify(execFile);
  try {
    const put = (rel: string, text: string): void => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    const pkg = {
      name: `${S}root`,
      version: '0.0.0',
      private: true,
      dependencies: {
        [`${S}a`]: '1.0.0',
        [`${S}b`]: '^2.0.0',
        [`${S}usespeer`]: '1.0.0',
        [`${S}peer`]: '2.0.0',
        [`${S}noint`]: '1.0.0',
        [`${S}flat`]: '1.0.0',
        [`${S}linked`]: '4.0.0',
      },
    };
    put('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
    const config = {
      imports: { [`${S}j`]: `jsr:${S}j@1.0.0` },
      links: ['./local/linked'],
      allowScripts: [`npm:${S}a`, `npm:${S}c@3`, `jsr:${S}j`],
    };
    put('deno.json', `${JSON.stringify(config, null, 2)}\n`);
    put('main.js', `import { j } from "${S}j";\nimport { r } from "${jsrUrl}remote.ts";\nconsole.log(j, r);\n`);
    put('local/linked/package.json', `${JSON.stringify({ name: `${S}linked`, version: '4.0.0', scripts: { postinstall: 'node l.js' } })}\n`);
    const env = denoRegenEnv(dir, r.url, jsrUrl);
    const deno = process.env['DENO'] ?? 'deno';
    // the remote module and the JSR package are reached from main.js, the npm packages from the config files
    await run(deno, ['install', '--lockfile-only', '--allow-import', '--entrypoint', 'main.js'], { cwd: dir, env, encoding: 'utf8' });
    await run(deno, ['install', '--lockfile-only'], { cwd: dir, env, encoding: 'utf8' });
    const rewrite = (t: string): string =>
      t.replaceAll(`127.0.0.1:${new URL(r.url).port}`, `127.0.0.1:${DENO_FIXTURE_NPM_PORT}`).replaceAll(`127.0.0.1:${new URL(jsrUrl).port}`, `127.0.0.1:${DENO_FIXTURE_JSR_PORT}`);
    const lock = rewrite(readFileSync(join(dir, 'deno.lock'), 'utf8'));
    mkdirSync(join(DENO_FIXTURE_DIR, 'local/linked'), { recursive: true });
    writeFileSync(join(DENO_FIXTURE_DIR, 'deno.lock'), lock);
    for (const f of ['deno.json', 'package.json', 'main.js', 'local/linked/package.json']) {
      writeFileSync(join(DENO_FIXTURE_DIR, f), rewrite(readFileSync(join(dir, f), 'utf8')));
    }
    return lock;
  } finally {
    await r.close();
    await new Promise<void>((resolve) => jsr.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}
