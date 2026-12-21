/**
 * Generates test/fixtures/yarn-berry/real/yarn.lock with real Yarn 4.19.0 (devDependency @yarnpkg/cli-dist):
 * `yarn install --mode=update-lockfile` (resolution and fetch only, no link or build step) in a temp project
 * whose registry is the fake registry, with registry, alias, file: dir, file: tarball, portal:, link:, patch:,
 * exec:, workspace: and http tarball dependencies. The ephemeral registry port is rewritten to 4873.
 * Yarn runs the project's own exec: generator (gen.js below) while fetching; nothing else is executed.
 *
 * Regenerate: SCRIPTKITTY_REGEN_BERRY=1 npx vitest run test/unit/lockfile-yarn-berry.test.ts
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startFakeRegistry } from '../../fake-registry/server.js';
import { writeTarGz } from '../../helpers/tar-write.js';

const S = '@kitty-fixture/';
export const BERRY_REAL = join(dirname(fileURLToPath(import.meta.url)), 'real', 'yarn.lock');
export const BERRY_FIXTURE_PORT = '4873';

export async function regenerateBerryLockfile(): Promise<string> {
  const yarn = createRequire(import.meta.url).resolve('@yarnpkg/cli-dist/bin/yarn.js');
  const r = await startFakeRegistry([
    { name: `${S}a`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } },
    { name: `${S}a`, version: '1.1.0', files: { 'index.js': 'x' } },
    { name: `${S}b`, version: '2.0.0', files: { 'index.js': 'b' } },
    { name: `${S}p`, version: '1.0.0', files: { 'index.js': 'module.exports = 1;\n' } },
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'kitty-berry-'));
  try {
    const put = (rel: string, text: string | Uint8Array): void => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    put(
      'package.json',
      JSON.stringify({
        name: `${S}root`,
        version: '0.0.0',
        private: true,
        packageManager: 'yarn@4.19.0',
        workspaces: ['packages/*'],
        dependencies: {
          [`${S}a`]: '^1.0.0',
          [`${S}alias`]: `npm:${S}b@^2.0.0`,
          [`${S}dir`]: 'file:./local/dir',
          [`${S}tgz`]: 'file:./local/t-1.0.0.tgz',
          [`${S}portal`]: 'portal:./local/portal',
          [`${S}linked`]: 'link:./local/linked',
          [`${S}p`]: `patch:${S}p@npm%3A1.0.0#./patches/p.patch`,
          [`${S}ws`]: 'workspace:^',
          [`${S}http`]: `${r.url}-/a-1.1.0.tgz`,
          [`${S}gen`]: 'exec:./gen.js',
        },
        dependenciesMeta: { [`${S}gen`]: { built: true } },
      }),
    );
    put('packages/ws/package.json', JSON.stringify({ name: `${S}ws`, version: '1.0.0', dependencies: { [`${S}a`]: '1.1.0' } }));
    put('local/dir/package.json', JSON.stringify({ name: `${S}dir`, version: '1.2.3', scripts: { postinstall: 'node x.js' } }));
    put('local/portal/package.json', JSON.stringify({ name: `${S}portal`, version: '3.0.0' }));
    put('local/linked/package.json', JSON.stringify({ name: `${S}linked`, version: '4.0.0' }));
    put('local/t-1.0.0.tgz', writeTarGz({ 'package.json': JSON.stringify({ name: `${S}tgz`, version: '1.0.0' }) }));
    put(
      'gen.js',
      "const fs = require('fs'); const path = require('path');\n" +
        "fs.mkdirSync(execEnv.buildDir, { recursive: true });\n" +
        "fs.writeFileSync(path.join(execEnv.buildDir, 'package.json'), JSON.stringify({ name: '@kitty-fixture/gen', version: '5.0.0' }));\n",
    );
    put('patches/p.patch', ['diff --git a/index.js b/index.js', '--- a/index.js', '+++ b/index.js', '@@ -1 +1 @@', '-module.exports = 1;', '+module.exports = 2;', ''].join('\n'));
    put(
      '.yarnrc.yml',
      [`npmRegistryServer: "${r.url.replace(/\/$/, '')}"`, 'unsafeHttpWhitelist:', '  - 127.0.0.1', 'enableTelemetry: false', 'enableGlobalCache: false', 'npmMinimalAgeGate: 0', ''].join('\n'),
    );
    // the fake registry runs in this process: spawn asynchronously, and keep proxies away from 127.0.0.1
    const env = { ...process.env, HTTP_PROXY: '', HTTPS_PROXY: '', http_proxy: '', https_proxy: '', NO_PROXY: '127.0.0.1', YARN_IGNORE_PATH: '1', YARN_ENABLE_TELEMETRY: '0', CI: '' };
    await promisify(execFile)(process.execPath, [yarn, 'install', '--mode=update-lockfile'], { cwd: dir, env, encoding: 'utf8' });
    const port = new URL(r.url).port;
    const lock = readFileSync(join(dir, 'yarn.lock'), 'utf8')
      .replaceAll(`127.0.0.1:${port}`, `127.0.0.1:${BERRY_FIXTURE_PORT}`)
      .replaceAll(`127.0.0.1%3A${port}`, `127.0.0.1%3A${BERRY_FIXTURE_PORT}`)
      .replaceAll(`127.0.0.1%253A${port}`, `127.0.0.1%253A${BERRY_FIXTURE_PORT}`);
    writeFileSync(BERRY_REAL, lock);
    return lock;
  } finally {
    await r.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
