import { describe, expect, it } from 'vitest';
import { pmRegistryFor, pmTarballUrl, sameRegistry, underRegistry } from '../../src/registry/effective.js';
import { memReader } from '../helpers/npm-project.js';

const S = '@kitty-fixture/';
const NPM = 'https://registry.npmjs.org/';
const YARN = 'https://registry.yarnpkg.com/';
const of = async (pm: Parameters<typeof pmRegistryFor>[0], files: Record<string, string>, env: Record<string, string> = {}, userNpmrc?: string) =>
  pmRegistryFor(pm, memReader(files).read, { env, ...(userNpmrc !== undefined ? { userNpmrc } : {}) });

describe('R57: the registry the package manager fetches a lockfile entry without a URL from', () => {
  it('yarn berry: .yarnrc.yml npmScopes, then npmRegistryServer, then registry.yarnpkg.com; never .npmrc', async () => {
    expect((await of('yarn-berry', {}))(`${S}a`)).toBe(YARN);
    expect((await of('yarn-berry', { '.npmrc': 'registry=https://npm.invalid/\n' }))(`${S}a`)).toBe(YARN);
    const r = await of('yarn-berry', {
      '.yarnrc.yml': 'npmRegistryServer: "https://r.invalid/sub"\nnpmScopes:\n  kitty-fixture:\n    npmRegistryServer: https://s.invalid\n',
    });
    expect(r(`${S}a`)).toBe('https://s.invalid/');
    const other = await of('yarn-berry', {
      '.yarnrc.yml': 'npmRegistryServer: "https://r.invalid/sub"\nnpmScopes:\n  other:\n    npmRegistryServer: https://s.invalid\n  kitty-fixture:\n    npmAlwaysAuth: "true"\n',
    });
    expect(other(`${S}a`)).toBe('https://r.invalid/sub/');
    expect((await of('yarn-berry', { '.yarnrc.yml': "npmRegistryServer: 'https://q.invalid/'\n" }))(`${S}a`)).toBe('https://q.invalid/');
  });

  it('yarn berry: YARN_NPM_REGISTRY_SERVER (any case) beats the rc file; a scope still beats it', async () => {
    const env = { yarn_npm_registry_server: 'https://env.invalid' };
    expect((await of('yarn-berry', { '.yarnrc.yml': 'npmRegistryServer: "https://r.invalid"\n' }, env))(`${S}a`)).toBe('https://env.invalid/');
    const files = { '.yarnrc.yml': 'npmRegistryServer: "https://r.invalid"\nnpmScopes:\n  kitty-fixture:\n    npmRegistryServer: "https://s.invalid"\n' };
    expect((await of('yarn-berry', files, env))(`${S}a`)).toBe('https://s.invalid/');
  });

  it('yarn berry: anything Yarn could read differently is unknown (undefined), never a guess', async () => {
    const unknown = async (rc: string, env: Record<string, string> = {}, name = `${S}a`) =>
      expect((await of('yarn-berry', { '.yarnrc.yml': rc }, env))(name), JSON.stringify(rc)).toBeUndefined();
    await unknown('npmRegistryServer: "${REG}"\n');
    await unknown('npmRegistryServer: "${REG:-https://r.invalid}"\n');
    await unknown('npmRegistryServer:\n  onConflict: reset\n  value: "https://r.invalid"\n');
    await unknown('npmRegistryServer: {a: b}\n');
    await unknown('npmRegistryServer: not a url\n');
    await unknown('npmRegistryServer: "ftp://r.invalid"\n');
    await unknown('npmRegistryServer: "https://u:p@r.invalid"\n');
    await unknown('npmRegistryServer: "https://r.invalid"\nnpmRegistryServer: "https://s.invalid"\n');
    await unknown('npmRegistryServer: "https://r.invalid"\n\tx: 1\n');
    await unknown('---\nnpmRegistryServer: "https://r.invalid"\n');
    await unknown('npmScopes:\n  onConflict: reset\n  value:\n    kitty-fixture:\n      npmRegistryServer: "https://r.invalid"\n', {}, `${S}a`);
    await unknown('npmScopes:\n  kitty-fixture:\n    npmRegistryServer:\n      value: "https://r.invalid"\n', {}, `${S}a`);
    await unknown('npmScopes:\n  kitty-fixture: x\n', {}, `${S}a`);
    await unknown('npmScopes: x\n', {}, `${S}a`);
    await unknown('', { YARN_RC_FILENAME: '.other.yml' });
    await unknown('', { YARN_NPM_SCOPES: '{}' }, `${S}a`);
    await unknown('', { YARN_NPM_REGISTRY_SERVER: 'not a url' });
  });

  it('npm-style (pnpm, npm, bun, deno): env, then project .npmrc, then the user .npmrc, then registry.npmjs.org', async () => {
    for (const pm of ['pnpm', 'npm', 'bun', 'deno'] as const) {
      expect((await of(pm, {}))(`${S}a`), pm).toBe(NPM);
      expect((await of(pm, { '.yarnrc.yml': 'npmRegistryServer: "https://y.invalid"\n' }))(`${S}a`), pm).toBe(NPM);
      expect((await of(pm, { '.npmrc': 'registry=https://p.invalid/x\n@other:registry=https://o.invalid\n' }))(`${S}a`), pm).toBe('https://p.invalid/x/');
      const r = await of(pm, { '.npmrc': 'registry=https://p.invalid/x\n@kitty-fixture:registry = "https://s.invalid"\n' });
      expect(r(`${S}a`), pm).toBe('https://s.invalid/');
      // the project's scope beats the env registry
      expect((await of(pm, { '.npmrc': '@kitty-fixture:registry=https://s.invalid\n' }, { NPM_CONFIG_REGISTRY: 'https://env.invalid' }))(`${S}a`), pm).toBe('https://s.invalid/');
      expect((await of(pm, { '.npmrc': 'registry=https://p.invalid\n' }, { npm_config_registry: 'https://env.invalid' }))(`${S}a`), pm).toBe('https://env.invalid/');
      expect((await of(pm, {}, {}, 'registry=https://user.invalid\n'))(`${S}a`), pm).toBe('https://user.invalid/');
      expect((await of(pm, { '.npmrc': 'registry=https://p.invalid\n' }, {}, 'registry=https://user.invalid\n'))(`${S}a`), pm).toBe('https://p.invalid/');
      expect((await of(pm, { '.npmrc': 'registry=${KITTY_REG}\n' }, { KITTY_REG: 'https://e.invalid' }))(`${S}a`), pm).toBe('https://e.invalid/');
    }
  });

  it('npm-style: what npm/pnpm could read differently is unknown', async () => {
    for (const npmrc of ['registry=${NOPE}\n', 'registry=https://a.invalid ; c\n', 'registry=https://a.invalid#c\n', '[sect]\nregistry=https://a.invalid\n', 'Registry=https://a.invalid\n', 'registry=not a url\n', 'registry=https://a\\.invalid\n']) {
      expect((await of('pnpm', { '.npmrc': npmrc }))(`${S}a`), npmrc).toBeUndefined();
    }
    expect((await of('pnpm', { '.npmrc': '@kitty-fixture:registry=${NOPE}\n' }))(`${S}a`)).toBeUndefined();
    expect((await of('pnpm', { '.npmrc': '@other:registry=${NOPE}\n' }))(`${S}a`)).toBe(NPM);
    // bun's own bunfig.toml can set the registry; yarn classic reads .yarnrc
    expect((await of('bun', { 'bunfig.toml': '[install]\nregistry = "https://b.invalid"\n' }))(`${S}a`)).toBeUndefined();
    expect((await of('yarn-classic', {}))(`${S}a`)).toBe(YARN);
    expect((await of('yarn-classic', { '.yarnrc': 'registry "https://c.invalid"\n' }))(`${S}a`)).toBeUndefined();
  });

  it('sameRegistry: origin and path; registry.yarnpkg.com and registry.npmjs.org are one only when scriptkitty uses one of them', () => {
    expect(sameRegistry('https://r.invalid/a/', 'https://R.invalid/a')).toBe(true);
    expect(sameRegistry('https://r.invalid/a/', 'https://r.invalid/')).toBe(false);
    expect(sameRegistry('https://r.invalid/', 'http://r.invalid/')).toBe(false);
    expect(sameRegistry('https://r.invalid/', 'https://r.invalid:8443/')).toBe(false);
    expect(sameRegistry(YARN, NPM)).toBe(true);
    expect(sameRegistry(NPM, YARN)).toBe(true);
    expect(sameRegistry(YARN, 'https://mirror.invalid/')).toBe(false);
    expect(sameRegistry('https://mirror.invalid/', NPM)).toBe(false);
    expect(sameRegistry('http://registry.yarnpkg.com/', NPM)).toBe(false);
    expect(sameRegistry('not a url', NPM)).toBe(false);
  });

  it('underRegistry: a URL is under a registry both tools use', () => {
    expect(underRegistry(`https://r.invalid/a/${S}x/-/x-1.0.0.tgz`, 'https://r.invalid/a/', 'https://r.invalid/a/')).toBe(true);
    expect(underRegistry(`https://r.invalid/ab/${S}x/-/x-1.0.0.tgz`, 'https://r.invalid/a/', 'https://r.invalid/a/')).toBe(false);
    expect(underRegistry(`https://r.invalid/a/x.tgz`, 'https://r.invalid/a/', 'https://other.invalid/')).toBe(false);
    expect(underRegistry(`https://evil.invalid/${S}x/-/x-1.0.0.tgz`, NPM, NPM)).toBe(false);
    expect(underRegistry(`https://registry.npmjs.org/${S}x/-/x-1.0.0.tgz`, YARN, NPM)).toBe(true);
    expect(underRegistry(`https://registry.yarnpkg.com/${S}x/-/x-1.0.0.tgz`, YARN, NPM)).toBe(true);
    expect(underRegistry(`https://registry.yarnpkg.com/${S}x/-/x-1.0.0.tgz`, YARN, 'https://mirror.invalid/')).toBe(false);
    expect(underRegistry('https://u:p@r.invalid/a/x.tgz', 'https://r.invalid/a/', 'https://r.invalid/a/')).toBe(false);
    expect(underRegistry('https://r.invalid/a/../b/x.tgz', 'https://r.invalid/a/', 'https://r.invalid/a/')).toBe(false);
    expect(underRegistry('nope', NPM, NPM)).toBe(false);
  });

  it('pmTarballUrl: the URL the package manager builds', () => {
    expect(pmTarballUrl('yarn-berry', 'https://r.invalid/sub/', `${S}x`, '1.0.0')).toBe('https://r.invalid/sub/@kitty-fixture%2fx/-/x-1.0.0.tgz');
    expect(pmTarballUrl('pnpm', 'https://r.invalid/', `${S}x`, '1.0.0')).toBe('https://r.invalid/@kitty-fixture/x/-/x-1.0.0.tgz');
  });
});
