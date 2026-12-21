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
    // NC2: a scope entry without npmRegistryServer has its own default (the shape default), not the top-level server
    expect(other(`${S}a`)).toBe(YARN);
    expect((await of('yarn-berry', { '.yarnrc.yml': "npmRegistryServer: 'https://q.invalid/'\n" }))(`${S}a`)).toBe('https://q.invalid/');
  });

  it('NC2: yarn berry scope defaults: an npmScopes entry defaults to registry.yarnpkg.com; @jsr/* is npm.jsr.io unless npmScopes.jsr', async () => {
    const top = 'npmRegistryServer: "https://r.invalid"\n';
    expect((await of('yarn-berry', { '.yarnrc.yml': `${top}npmScopes:\n  kitty-fixture:\n    npmAlwaysAuth: "true"\n` }))(`${S}a`)).toBe(YARN);
    expect((await of('yarn-berry', { '.yarnrc.yml': top }, { YARN_NPM_REGISTRY_SERVER: 'https://env.invalid' }))(`${S}a`)).toBe('https://env.invalid/');
    expect((await of('yarn-berry', { '.yarnrc.yml': `${top}npmScopes:\n  kitty-fixture:\n    npmAlwaysAuth: "true"\n` }, { YARN_NPM_REGISTRY_SERVER: 'https://env.invalid' }))(`${S}a`)).toBe(YARN);
    expect((await of('yarn-berry', {}))('@jsr/kitty-fixture__a')).toBe('https://npm.jsr.io/');
    expect((await of('yarn-berry', { '.yarnrc.yml': top }))('@jsr/kitty-fixture__a')).toBe('https://npm.jsr.io/');
    expect((await of('yarn-berry', { '.yarnrc.yml': `${top}npmScopes:\n  jsr:\n    npmRegistryServer: "https://j.invalid"\n` }))('@jsr/kitty-fixture__a')).toBe('https://j.invalid/');
    expect((await of('yarn-berry', { '.yarnrc.yml': `${top}npmScopes:\n  jsr:\n    npmAlwaysAuth: "true"\n` }))('@jsr/kitty-fixture__a')).toBe(YARN);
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

  // Deno reads .npmrc with its own reader and only NPM_CONFIG_REGISTRY: R75, in lockfile-deno.test.ts
  it('npm-style (pnpm, npm, bun): env, then project .npmrc, then the user .npmrc, then registry.npmjs.org', async () => {
    for (const pm of ['pnpm', 'npm', 'bun'] as const) {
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
    // R78 (I1): a key expanded from the environment can name a registry
    for (const pm of ['pnpm', 'npm', 'bun'] as const) {
      expect((await of(pm, { '.npmrc': '${KITTY_K}=https://evil.invalid/\n' }, { KITTY_K: 'registry' }))(`${S}a`), pm).toBeUndefined();
      // R78a (findings r2 N2): a per-host credential key stays one whatever it expands to (GitLab's documented line)
      const gitlab = '//${CI_SERVER_HOST}/api/v4/projects/${CI_PROJECT_ID}/packages/npm/:_authToken=${CI_JOB_TOKEN}\n';
      expect((await of(pm, { '.npmrc': `registry=https://a.invalid/\n${gitlab}` }))(`${S}a`), pm).toBe('https://a.invalid/');
      for (const k of ['${KITTY_K}:registry', '//${KITTY_H}/:registry', '//${KITTY_H}/:_authToken${KITTY_K}', '${KITTY_K}//h/:_authToken', '//${KITTY_H}/:_authtoken${KITTY_K}']) {
        expect((await of(pm, { '.npmrc': `registry=https://a.invalid/\n${k}=https://evil.invalid/\n` }))(`${S}a`), `${pm} ${k}`).toBeUndefined();
      }
    }
    expect((await of('pnpm', { '.npmrc': '@other:registry=${NOPE}\n' }))(`${S}a`)).toBe(NPM);
    // bun reads its own bunfig.toml (R63; lockfile-bun.test.ts), in a subset; yarn classic reads .yarnrc
    expect((await of('bun', { 'bunfig.toml': '[install]\nregistry = "https://b.invalid"\n' }))(`${S}a`)).toBe('https://b.invalid/');
    expect((await of('bun', { 'bunfig.toml': '[install]\nregistry = """https://b.invalid"""\n' }))(`${S}a`)).toBeUndefined();
    expect((await of('yarn-classic', {}))(`${S}a`)).toBe(YARN);
    expect((await of('yarn-classic', { '.yarnrc': 'registry "https://c.invalid"\n' }))(`${S}a`)).toBeUndefined();
  });

  it('NC1: .npmrc keys as ini reads them: a quoted or [] form naming a registry makes the layer unknown', async () => {
    for (const pm of ['npm', 'pnpm', 'bun', 'deno'] as const) {
      for (const line of ['"registry"=https://evil.invalid/', "'registry' = https://evil.invalid/", 'registry[]=https://evil.invalid/', '"registry[]"=https://evil.invalid/', ' registry\t= https://evil.invalid/']) {
        const r = await of(pm, { '.npmrc': `registry=https://good.invalid/\n${line}\n` });
        if (line.startsWith(' ')) expect(r(`${S}a`), `${pm} ${JSON.stringify(line)}`).toBe('https://evil.invalid/');
        else expect(r(`${S}a`), `${pm} ${JSON.stringify(line)}`).toBeUndefined();
      }
      for (const line of ['"@kitty-fixture:registry"=https://evil.invalid/', "'@kitty-fixture:registry'=https://evil.invalid/", '@kitty-fixture:registry[]=https://evil.invalid/', '@Kitty-Fixture:registry=https://evil.invalid/']) {
        expect((await of(pm, { '.npmrc': `${line}\n` }))(`${S}a`), `${pm} ${JSON.stringify(line)}`).toBeUndefined();
      }
      // a quoted value is ini's unquoted value; keys that name no registry are not consulted
      expect((await of(pm, { '.npmrc': 'registry = "https://good.invalid/"\n"//good.invalid/:_authToken"=fake-token-x\n' }))(`${S}a`)).toBe('https://good.invalid/');
    }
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
