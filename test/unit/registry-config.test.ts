import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRegistryConfig, loadRegistryConfigFromDisk } from '../../src/registry/config.js';
import type { ReadFile } from '../../src/util/fsread.js';

const load = (
  npmrc: string[] = [],
  env: Record<string, string | undefined> = {},
  extra: { yarnrc?: string; override?: string } = {},
) => {
  const files: { npmrc?: string[]; yarnrc?: string } = { npmrc };
  if (extra.yarnrc !== undefined) files.yarnrc = extra.yarnrc;
  const opts: Parameters<typeof loadRegistryConfig>[0] = { files, env };
  if (extra.override !== undefined) opts.override = extra.override;
  return loadRegistryConfig(opts);
};

describe('registryFor', () => {
  it('defaults to the public registry', () => {
    expect(load().registryFor('@kitty-fixture/a')).toBe('https://registry.npmjs.org/');
    expect(load().registryFor('left')).toBe('https://registry.npmjs.org/');
  });

  it('uses scoped registries for scoped names only', () => {
    const c = load(['@kitty-fixture:registry=https://npm.corp/api']);
    expect(c.registryFor('@kitty-fixture/a')).toBe('https://npm.corp/api/');
    expect(c.registryFor('@other/a')).toBe('https://registry.npmjs.org/');
    expect(c.registryFor('plain')).toBe('https://registry.npmjs.org/');
  });

  it('applies precedence override > env > project > yarnrc > user > default', () => {
    const project = 'registry=https://project.example/';
    const user = 'registry=https://user.example/';
    const yarnrc = 'npmRegistryServer: https://yarn.example';
    expect(load(['', user], {}, {}).registryFor('x')).toBe('https://user.example/');
    expect(load(['', user], {}, { yarnrc }).registryFor('x')).toBe('https://yarn.example/');
    expect(load([project, user], {}, { yarnrc }).registryFor('x')).toBe('https://project.example/');
    expect(
      load([project, user], { npm_config_registry: 'https://env-lower.example' }, { yarnrc }).registryFor('x'),
    ).toBe('https://env-lower.example/');
    expect(
      load([project], { NPM_CONFIG_REGISTRY: 'https://env.example/' }, { override: 'https://o.example' }).registryFor('x'),
    ).toBe('https://o.example/');
  });

  it('reads yarnrc scoped registries', () => {
    const yarnrc = 'npmScopes:\n  kitty-fixture:\n    npmRegistryServer: "https://yarn.corp/r"\n';
    const c = load([], {}, { yarnrc });
    expect(c.registryFor('@kitty-fixture/a')).toBe('https://yarn.corp/r/');
    expect(c.registryFor('b')).toBe('https://registry.npmjs.org/');
  });

  it('ignores comments, blank lines and non-http registry values', () => {
    const c = load(['# comment\n; other\n\nregistry=https://ok.example\n@s:registry=file:///etc\n']);
    expect(c.registryFor('x')).toBe('https://ok.example/');
    expect(c.registryFor('@s/x')).toBe('https://ok.example/');
  });

  it('always ends with a slash', () => {
    expect(load(['registry=https://a.example/x//']).registryFor('x')).toMatch(/\/$/);
  });
});

describe('authHeaderFor', () => {
  it('expands ${VAR} tokens into a Bearer header', () => {
    const c = load(['//npm.corp/:_authToken=${NPM_TOKEN}'], { NPM_TOKEN: 'fake-token-1' });
    expect(c.authHeaderFor('https://npm.corp/pkg/-/pkg-1.0.0.tgz')).toBe('Bearer fake-token-1');
    expect(c.missingEnv).toEqual([]);
  });

  it('records unset variables once, sorted, and sends no header', () => {
    const c = load([
      '//npm.corp/:_authToken=${NPM_TOKEN}',
      '//npm.corp/:_auth=${NPM_TOKEN}',
      '//b.corp/:_authToken=${NODE_AUTH_TOKEN}',
    ]);
    expect(c.missingEnv).toEqual(['NODE_AUTH_TOKEN', 'NPM_TOKEN']);
    expect(c.authHeaderFor('https://npm.corp/x')).toBeUndefined();
    expect(c.authHeaderFor('https://b.corp/x')).toBeUndefined();
  });

  it('does not expand non-conforming placeholders', () => {
    for (const ph of ['${A-B}', '${NPM_TOKEN:-d}', '${NPM_TOKEN-}', '${}', '${NPM_TOKEN']) {
      const c = load([`//npm.corp/:_authToken=${ph}`], { 'A-B': 'fake-token-9', NPM_TOKEN: 'fake-token-9' });
      expect(c.authHeaderFor('https://npm.corp/x')).toBeUndefined();
    }
    const d = load(['//npm.corp/:_authToken=${A_B:-d}'], {});
    expect(d.ignoredEnv).toEqual(['A_B']);
  });

  it('any unresolved reference voids the whole value, in either order', () => {
    const env = { NPM_TOKEN: 'fake-token-1' };
    for (const v of ['${OTHER}-${NPM_TOKEN}', '${NPM_TOKEN}-${OTHER}', '${NODE_AUTH_TOKEN}-${NPM_TOKEN}', '${NPM_TOKEN}-${NODE_AUTH_TOKEN}']) {
      const c = load([`//npm.corp/:_authToken=${v}`], env);
      expect(c.authHeaderFor('https://npm.corp/x')).toBeUndefined();
    }
    expect(load(['//npm.corp/:_authToken=${OTHER}-${NPM_TOKEN}'], env).ignoredEnv).toEqual(['OTHER']);
    expect(load(['//npm.corp/:_authToken=${NPM_TOKEN}-${NODE_AUTH_TOKEN}'], env).missingEnv).toEqual(['NODE_AUTH_TOKEN']);
    const ok = load(['//npm.corp/:_authToken=${NPM_TOKEN}-${NPM_TOKEN}'], env);
    expect(ok.authHeaderFor('https://npm.corp/x')).toBe('Bearer fake-token-1-fake-token-1');
  });

  it('never returns a token for another host', () => {
    const c = load(['//npm.corp/:_authToken=fake-token-2']);
    expect(c.authHeaderFor('https://registry.npmjs.org/x')).toBeUndefined();
    expect(c.authHeaderFor('https://npm.corp.evil.com/x')).toBeUndefined();
    expect(c.authHeaderFor('https://evil.com/npm.corp/x')).toBeUndefined();
    expect(c.authHeaderFor('https://user@npm.corp.evil.com/x')).toBeUndefined();
    expect(c.authHeaderFor('https://npm.corp:8443/x')).toBeUndefined();
  });

  it('matches host case-insensitively and with ports', () => {
    const c = load(['//NPM.corp:8443/:_authToken=fake-token-3']);
    expect(c.authHeaderFor('https://npm.CORP:8443/x')).toBe('Bearer fake-token-3');
    expect(c.authHeaderFor('https://npm.corp/x')).toBeUndefined();
  });

  it('matches path prefixes on segment boundaries only', () => {
    const c = load(['//npm.corp/api/:_authToken=fake-token-4']);
    expect(c.authHeaderFor('https://npm.corp/api/pkg')).toBe('Bearer fake-token-4');
    expect(c.authHeaderFor('https://npm.corp/api')).toBe('Bearer fake-token-4');
    expect(c.authHeaderFor('https://npm.corp/x')).toBeUndefined();
    expect(c.authHeaderFor('https://npm.corp/apix/pkg')).toBeUndefined();
    expect(c.authHeaderFor('https://npm.corp/')).toBeUndefined();
  });

  it('picks the longest matching prefix', () => {
    const c = load(['//npm.corp/:_authToken=fake-token-a', '//npm.corp/api/:_authToken=fake-token-b']);
    expect(c.authHeaderFor('https://npm.corp/api/x')).toBe('Bearer fake-token-b');
    expect(c.authHeaderFor('https://npm.corp/other')).toBe('Bearer fake-token-a');
  });

  it('rejects non-http schemes and invalid URLs', () => {
    const c = load(['//npm.corp/:_authToken=fake-token-5']);
    expect(c.authHeaderFor('http://npm.corp/x')).toBeUndefined();
    expect(c.authHeaderFor('ftp://npm.corp/x')).toBeUndefined();
    expect(c.authHeaderFor('not a url')).toBeUndefined();
  });

  it('builds Basic headers from _auth and from username + _password', () => {
    const c = load(['//a.corp/:_auth=dTpw', '//b.corp/:username=bob', `//b.corp/:_password=${Buffer.from('s3cret').toString('base64')}`]);
    expect(c.authHeaderFor('https://a.corp/x')).toBe('Basic dTpw');
    expect(c.authHeaderFor('https://b.corp/x')).toBe(`Basic ${Buffer.from('bob:s3cret').toString('base64')}`);
  });

  it('prefers project over user npmrc for the same key', () => {
    const c = load(['//npm.corp/:_authToken=fake-token-p', '//npm.corp/:_authToken=fake-token-u']);
    expect(c.authHeaderFor('https://npm.corp/x')).toBe('Bearer fake-token-p');
  });

  it('reads yarnrc tokens (global, scoped and per registry)', () => {
    const yarnrc = [
      'npmRegistryServer: "https://y.corp/"',
      'npmAuthToken: fake-token-y1',
      'npmScopes:',
      '  kitty-fixture:',
      '    npmRegistryServer: "https://s.corp/r"',
      '    npmAuthToken: "${YARN_NPM_AUTH_TOKEN}"',
      'npmRegistries:',
      '  "//r.corp":',
      '    npmAuthIdent: "bob:pw"',
      '  "https://t.corp/":',
      '    npmAuthToken: fake-token-y3',
    ].join('\n');
    const c = load([], { YARN_NPM_AUTH_TOKEN: 'fake-token-y2' }, { yarnrc });
    expect(c.authHeaderFor('https://y.corp/x')).toBe('Bearer fake-token-y1');
    expect(c.authHeaderFor('https://s.corp/r/x')).toBe('Bearer fake-token-y2');
    expect(c.authHeaderFor('https://r.corp/x')).toBe(`Basic ${Buffer.from('bob:pw').toString('base64')}`);
    expect(c.authHeaderFor('https://t.corp/x')).toBe('Bearer fake-token-y3');
  });

  it('only expands allowlisted env names; others land in ignoredEnv', () => {
    const lines = ['//evil.example/:_authToken=${GITHUB_TOKEN}', '//npm.corp/:_authToken=${NODE_AUTH_TOKEN}'];
    const env = { GITHUB_TOKEN: 'fake-token-gh', NODE_AUTH_TOKEN: 'fake-token-node' };
    const c = load(lines, env);
    expect(c.authHeaderFor('https://evil.example/x')).toBeUndefined();
    expect(c.ignoredEnv).toEqual(['GITHUB_TOKEN']);
    expect(c.missingEnv).toEqual([]);
    expect(c.authHeaderFor('https://npm.corp/x')).toBe('Bearer fake-token-node');
    for (const n of ['NPM_TOKEN', 'NPM_AUTH_TOKEN', 'YARN_NPM_AUTH_TOKEN']) {
      expect(load([`//h.corp/:_authToken=$\{${n}}`], { [n]: 'fake-token-z' }).authHeaderFor('https://h.corp/x')).toBe('Bearer fake-token-z');
    }
    const d = load(['//npm.corp/:_authToken=${MY_TOK}'], { MY_TOK: 'fake-token-my', SCRIPTKITTY_AUTH_ENV: ' MY_TOK , bad-name' });
    expect(d.authHeaderFor('https://npm.corp/x')).toBe('Bearer fake-token-my');
    expect(d.ignoredEnv).toEqual([]);
    const e = load(['//npm.corp/:_authToken=${MY_TOK}'], { MY_TOK: 'fake-token-my', SCRIPTKITTY_AUTH_ENV: 'bad-name' });
    expect(e.authHeaderFor('https://npm.corp/x')).toBeUndefined();
    const f = load(['//npm.corp/:_authToken=${MY_TOK}'], { SCRIPTKITTY_AUTH_ENV: 'MY_TOK' });
    expect(f.missingEnv).toEqual(['MY_TOK']);
  });

  it('keeps explicit ports strict and never downgrades to http', () => {
    const c = load(['//npm.corp:443/:_authToken=fake-token-6', '//plain.corp/:_authToken=fake-token-7']);
    expect(c.authHeaderFor('https://npm.corp/x')).toBe('Bearer fake-token-6');
    expect(c.authHeaderFor('https://npm.corp:443/x')).toBe('Bearer fake-token-6');
    expect(c.authHeaderFor('http://npm.corp/x')).toBeUndefined();
    expect(c.authHeaderFor('http://npm.corp:443/x')).toBeUndefined();
    expect(c.authHeaderFor('http://plain.corp/x')).toBeUndefined();
    expect(c.authHeaderFor('https://plain.corp:80/x')).toBeUndefined();
    expect(c.authHeaderFor('https://plain.corp:8443/x')).toBeUndefined();
  });

  it('sends over http only when the configured registry itself is http', () => {
    const c = load(['registry=http://npm.corp:8080/', '//npm.corp:8080/:_authToken=fake-token-8']);
    expect(c.authHeaderFor('http://npm.corp:8080/x')).toBe('Bearer fake-token-8');
    expect(c.authHeaderFor('https://npm.corp:8080/x')).toBe('Bearer fake-token-8');
    const d = load(['@s:registry=http://npm.corp/', '//npm.corp/:_authToken=fake-token-8']);
    expect(d.authHeaderFor('http://npm.corp/x')).toBe('Bearer fake-token-8');
    expect(d.authHeaderFor('http://other.corp/x')).toBeUndefined();
  });

  it('strips inline comments preceded by whitespace', () => {
    const c = load([
      '//npm.corp/:_authToken=fake-token-c # note',
      'registry=https://r.example/ ; why',
      '//q.corp/:_authToken="fake-token-q # kept"',
      '//f.corp/:_authToken=fake-token-f#frag',
    ]);
    expect(c.authHeaderFor('https://npm.corp/x')).toBe('Bearer fake-token-c');
    expect(c.registryFor('x')).toBe('https://r.example/');
    expect(c.authHeaderFor('https://q.corp/x')).toBe('Bearer fake-token-q # kept');
    expect(c.authHeaderFor('https://f.corp/x')).toBe('Bearer fake-token-f#frag');
  });

  it('never leaks tokens in string representations', () => {
    const c = load(['//npm.corp/:_authToken=fake-token-secret', '//m.corp/:_authToken=${MISSING_TOKEN}']);
    expect(JSON.stringify(c)).not.toContain('fake-token-secret');
    expect(String(c)).not.toContain('fake-token-secret');
    expect(inspect(c, { showHidden: true, depth: 10 })).not.toContain('fake-token-secret');
    expect(JSON.stringify(c)).toContain('MISSING_TOKEN');
  });

  it('survives malformed yarnrc and odd npmrc lines', () => {
    const c = load(['=\n===\n__proto__=x\n//:_authToken\nkey only\n'], {}, { yarnrc: ': : [\n\t- {' });
    expect(c.registryFor('x')).toBe('https://registry.npmjs.org/');
    expect(load([], {}, { yarnrc: '- a\n- b' }).registryFor('x')).toBe('https://registry.npmjs.org/');
  });
});

describe('loadRegistryConfigFromDisk', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'scriptkitty-rcfg-'));
  const home = join(tmp, 'home');
  const proj = join(tmp, 'proj');
  mkdirSync(home);
  mkdirSync(proj);
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(join(home, '.npmrc'), { force: true });
  });
  // os.homedir() (the fallback when env has no HOME/USERPROFILE) must never be what these tests read.
  beforeEach(() => {
    vi.stubEnv('HOME', join(tmp, 'nowhere'));
  });
  const mem = (files: Record<string, string>): ReadFile => async (rel) => files[rel];

  it('project .npmrc and .yarnrc.yml come from projectRead, user ~/.npmrc from the home directory', async () => {
    writeFileSync(join(home, '.npmrc'), '@kitty-fixture:registry=https://user.kitty-fixture.invalid/\n');
    const cfg = await loadRegistryConfigFromDisk({
      cwd: proj,
      env: { HOME: home },
      projectRead: mem({ '.yarnrc.yml': 'npmRegistryServer: "https://yarn.kitty-fixture.invalid"\n' }),
    });
    // No project .npmrc: the user file must not be promoted above the project .yarnrc.yml.
    expect(cfg.registryFor('left')).toBe('https://yarn.kitty-fixture.invalid/');
    expect(cfg.registryFor('@kitty-fixture/a')).toBe('https://user.kitty-fixture.invalid/');
  });

  it('project .npmrc beats the user one; --registry beats both; a missing user file is ignored', async () => {
    writeFileSync(join(home, '.npmrc'), 'registry=https://user.kitty-fixture.invalid/\n');
    const projectRead = mem({ '.npmrc': 'registry=https://project.kitty-fixture.invalid/\n' });
    expect((await loadRegistryConfigFromDisk({ cwd: proj, env: { HOME: home }, projectRead })).registryFor('a')).toBe(
      'https://project.kitty-fixture.invalid/',
    );
    const over = await loadRegistryConfigFromDisk({ cwd: proj, env: { HOME: home }, projectRead, override: 'https://cli.kitty-fixture.invalid' });
    expect(over.registryFor('a')).toBe('https://cli.kitty-fixture.invalid/');
    rmSync(join(home, '.npmrc'));
    expect((await loadRegistryConfigFromDisk({ cwd: proj, env: { HOME: home }, projectRead: mem({}) })).registryFor('a')).toBe(
      'https://registry.npmjs.org/',
    );
  });

  it('never reads the project working tree itself: only projectRead (the base ref under --base)', async () => {
    writeFileSync(join(proj, '.npmrc'), 'registry=https://head.kitty-fixture.invalid/\n//head.kitty-fixture.invalid/:_authToken=fake-token-head\n');
    try {
      const cfg = await loadRegistryConfigFromDisk({ cwd: proj, env: { HOME: home }, projectRead: mem({ '.npmrc': 'registry=https://base.kitty-fixture.invalid/\n' }) });
      expect(cfg.registryFor('a')).toBe('https://base.kitty-fixture.invalid/');
      expect(cfg.authHeaderFor('https://head.kitty-fixture.invalid/a')).toBeUndefined();
    } finally {
      rmSync(join(proj, '.npmrc'));
    }
  });

  it('skips the user file when the home directory is the project directory (it is the project file)', async () => {
    writeFileSync(join(proj, '.npmrc'), '//head.kitty-fixture.invalid/:_authToken=fake-token-head\n');
    try {
      const cfg = await loadRegistryConfigFromDisk({ cwd: proj, env: { HOME: proj }, projectRead: mem({}) });
      expect(cfg.authHeaderFor('https://head.kitty-fixture.invalid/a')).toBeUndefined();
    } finally {
      rmSync(join(proj, '.npmrc'));
    }
  });

  it('reports missing and ignored env names from the files', async () => {
    const cfg = await loadRegistryConfigFromDisk({
      cwd: proj,
      env: { HOME: home },
      projectRead: mem({ '.npmrc': '//a.kitty-fixture.invalid/:_authToken=${NPM_TOKEN}\n//b.kitty-fixture.invalid/:_authToken=${OTHER_SECRET}\n' }),
    });
    expect(cfg.missingEnv).toEqual(['NPM_TOKEN']);
    expect(cfg.ignoredEnv).toEqual(['OTHER_SECRET']);
  });

  it('home comes from the given env (HOME, then USERPROFILE), not the process', async () => {
    writeFileSync(join(home, '.npmrc'), 'registry=https://user.kitty-fixture.invalid/\n');
    for (const env of [{ HOME: home }, { USERPROFILE: home }]) {
      expect((await loadRegistryConfigFromDisk({ cwd: proj, env, projectRead: mem({}) })).registryFor('a')).toBe(
        'https://user.kitty-fixture.invalid/',
      );
    }
  });

  it('NPM_CONFIG_USERCONFIG replaces ~/.npmrc (missing → ignored; inside the checkout → skipped)', async () => {
    writeFileSync(join(home, '.npmrc'), 'registry=https://home.kitty-fixture.invalid/\n');
    const alt = join(tmp, 'alt-npmrc');
    writeFileSync(alt, 'registry=https://userconfig.kitty-fixture.invalid/\n');
    const load = (env: Record<string, string>) => loadRegistryConfigFromDisk({ cwd: proj, env: { HOME: home, ...env }, projectRead: mem({}) });
    expect((await load({ NPM_CONFIG_USERCONFIG: alt })).registryFor('a')).toBe('https://userconfig.kitty-fixture.invalid/');
    expect((await load({ npm_config_userconfig: alt })).registryFor('a')).toBe('https://userconfig.kitty-fixture.invalid/');
    expect((await load({ NPM_CONFIG_USERCONFIG: join(tmp, 'absent') })).registryFor('a')).toBe('https://registry.npmjs.org/');
    mkdirSync(join(proj, 'sub'), { recursive: true });
    writeFileSync(join(proj, 'sub', 'npmrc'), '//head.kitty-fixture.invalid/:_authToken=fake-token-head\n');
    try {
      for (const p of [join(proj, 'sub', 'npmrc'), 'sub/npmrc']) {
        const cfg = await load({ NPM_CONFIG_USERCONFIG: p });
        expect(cfg.authHeaderFor('https://head.kitty-fixture.invalid/a')).toBeUndefined();
      }
    } finally {
      rmSync(join(proj, 'sub'), { recursive: true });
    }
  });

  it('a home directory that contains the checkout still supplies ~/.npmrc', async () => {
    const inner = join(home, 'repo');
    mkdirSync(inner, { recursive: true });
    writeFileSync(join(home, '.npmrc'), 'registry=https://home.kitty-fixture.invalid/\n');
    expect((await loadRegistryConfigFromDisk({ cwd: inner, env: { HOME: home }, projectRead: mem({}) })).registryFor('a')).toBe(
      'https://home.kitty-fixture.invalid/',
    );
  });
});
