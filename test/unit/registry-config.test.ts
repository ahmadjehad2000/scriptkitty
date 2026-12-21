import { describe, expect, it } from 'vitest';
import { loadRegistryConfig } from '../../src/registry/config.js';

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
      '//b.corp/:_authToken=${A_TOKEN}',
    ]);
    expect(c.missingEnv).toEqual(['A_TOKEN', 'NPM_TOKEN']);
    expect(c.authHeaderFor('https://npm.corp/x')).toBeUndefined();
    expect(c.authHeaderFor('https://b.corp/x')).toBeUndefined();
  });

  it('does not expand non-conforming placeholders', () => {
    const c = load(['//npm.corp/:_authToken=${A-B}'], { 'A-B': 'fake-token-9' });
    expect(c.authHeaderFor('https://npm.corp/x')).toBe('Bearer ${A-B}');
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

  it('only sends over http when the request itself is http', () => {
    const c = load(['//npm.corp/:_authToken=fake-token-5']);
    expect(c.authHeaderFor('http://npm.corp/x')).toBe('Bearer fake-token-5');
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
      '    npmAuthToken: "${YARN_TOKEN}"',
      'npmRegistries:',
      '  "//r.corp":',
      '    npmAuthIdent: "bob:pw"',
      '  "https://t.corp/":',
      '    npmAuthToken: fake-token-y3',
    ].join('\n');
    const c = load([], { YARN_TOKEN: 'fake-token-y2' }, { yarnrc });
    expect(c.authHeaderFor('https://y.corp/x')).toBe('Bearer fake-token-y1');
    expect(c.authHeaderFor('https://s.corp/r/x')).toBe('Bearer fake-token-y2');
    expect(c.authHeaderFor('https://r.corp/x')).toBe(`Basic ${Buffer.from('bob:pw').toString('base64')}`);
    expect(c.authHeaderFor('https://t.corp/x')).toBe('Bearer fake-token-y3');
  });

  it('never leaks tokens in string representations', () => {
    const c = load(['//npm.corp/:_authToken=fake-token-secret', '//m.corp/:_authToken=${MISSING_TOKEN}']);
    expect(JSON.stringify(c)).not.toContain('fake-token-secret');
    expect(String(c)).not.toContain('fake-token-secret');
    expect(JSON.stringify(c)).toContain('MISSING_TOKEN');
  });

  it('survives malformed yarnrc and odd npmrc lines', () => {
    const c = load(['=\n===\n__proto__=x\n//:_authToken\nkey only\n'], {}, { yarnrc: ': : [\n\t- {' });
    expect(c.registryFor('x')).toBe('https://registry.npmjs.org/');
    expect(load([], {}, { yarnrc: '- a\n- b' }).registryFor('x')).toBe('https://registry.npmjs.org/');
  });
});
