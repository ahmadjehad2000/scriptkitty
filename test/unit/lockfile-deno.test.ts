import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { denoApprovals, parseDenoApprovals } from '../../src/approvals/deno.js';
import { readApprovals } from '../../src/approvals/index.js';
import { analyzeNames, runCheck } from '../../src/core/engine.js';
import { addPin, emptyPins, serializePins } from '../../src/core/pins.js';
import type { ResolvedPackage } from '../../src/core/model.js';
import { denoAdapter } from '../../src/lockfiles/deno.js';
import { detectLockfiles, registeredAdapters } from '../../src/lockfiles/detect.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { createRegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfigFromDisk } from '../../src/registry/config.js';
import { pmInstallRedirect, pmRegistryFor } from '../../src/registry/effective.js';
import { renderMarkdown } from '../../src/report/markdown.js';
import { renderText } from '../../src/report/text.js';
import { startFakeRegistry, type FakePkg } from '../fake-registry/server.js';
import { DENO_FIXTURE_DIR, regenerateDenoFixture } from '../fixtures/deno/regen.js';
import { memReader } from '../helpers/npm-project.js';
import { fsExists, fsReader } from '../../src/util/fsread.js';
import { submoduleRepo } from '../helpers/git-submodule.js';
import { gitHeadReader, gitReader } from '../../src/util/git.js';

const fixture = (f: string): string => readFileSync(`${DENO_FIXTURE_DIR}/${f}`, 'utf8');
const S = '@kitty-fixture/';
const SRI = 'sha512-ksybybX5NkVzy+sNhDzyg9l9okIiGBiKMuAt76OrT+7j0Phj3ETrnlPt2Z7007SMsPQZyDAoHKerEy4Kc4sLSA==';
const parse = (c: string): ResolvedPackage[] => denoAdapter.parse(c, 'deno.lock');

/** A minimal deno.lock with the given `npm` entries (raw JSON text). */
const lockOf = (npm: string, o: { version?: string; top?: string } = {}): string =>
  `{\n  "version": ${o.version ?? '"5"'},${o.top ?? ''}\n  "npm": {\n${npm}\n  }\n}\n`;
const entry = (key: string, body: string): string => `    ${JSON.stringify(key)}: ${body}`;

const errOf = (f: () => unknown): Error => {
  let e: unknown;
  try {
    f();
  } catch (x) {
    e = x;
  }
  expect(e).toBeInstanceOf(LockfileError);
  for (const l of (e as Error).message.split('\n')) expect(l.startsWith('::') || l.startsWith('##[')).toBe(false);
  return e as Error;
};
const err = (c: string, re: RegExp): void => {
  expect(errOf(() => parse(c)).message, c).toMatch(re);
};
const brief = (pkgs: ResolvedPackage[]) =>
  pkgs.map((p) => {
    const o: Record<string, unknown> = { n: p.name, v: p.version, s: p.source, h: p.hasInstallScript };
    if (p.resolved !== undefined) o['r'] = p.resolved;
    if (p.integrity !== undefined) o['i'] = p.integrity.slice(0, 12);
    return o;
  });

describe('deno adapter', () => {
  if (process.env['SCRIPTKITTY_REGEN_DENO'] === '1') {
    it('regenerates the real Deno 2.9.9 lockfile', async () => {
      await regenerateDenoFixture();
    }, 60_000);
  }

  it('is registered for deno.lock', async () => {
    expect(registeredAdapters()).toContain(denoAdapter);
    expect(denoAdapter.pm).toBe('deno');
    expect(denoAdapter.filenames).toEqual(['deno.lock']);
    const m = memReader({ 'deno.lock': fixture('deno.lock'), 'deno.json': fixture('deno.json') });
    const found = await detectLockfiles(m.read, m.exists);
    expect(found.map((f) => [f.path, f.adapter.pm])).toEqual([['deno.lock', 'deno']]);
    // the fixture's deno.json: links (the linked entry stands) and allowScripts (jsr: entries approve nothing)
    expect(await denoAdapter.refine!(parse(fixture('deno.lock')), m.read, 'deno.lock')).toHaveLength(11);
    expect(await readApprovals(['deno'], m.read)).toEqual([
      { name: `${S}a`, pm: 'deno', via: 'deno.json#allowScripts' },
      { name: `${S}c`, pm: 'deno', via: 'deno.json#allowScripts' },
    ]);
  });

  it('reads the real Deno 2.9.9 lockfile: npm entries by what Deno fetches, the scripts flag as the hint', () => {
    const pkgs = parse(fixture('deno.lock'));
    expect(brief(pkgs)).toEqual([
      { n: `${S}a`, v: '1.0.0', s: 'registry', h: true, i: 'sha512-ksyby' },
      { n: `${S}b`, v: '2.0.0', s: 'registry', h: false, i: 'sha512-nfV0R' },
      { n: `${S}c`, v: '3.0.0', s: 'registry', h: true, i: 'sha512-S3fTs' },
      // a tarball URL off the registry layout is fetched as it is (R44)
      { n: `${S}flat`, v: '1.0.0', s: 'tarball', h: false, r: 'https://registry.npmjs.org/@kitty-fixture/flat/-/flat-latest.tgz', i: 'sha512-IWAam' },
      // a JSR package's npm dependency is an npm entry like any other
      { n: `${S}jdep`, v: '1.0.0', s: 'registry', h: true, i: 'sha512-H4RuH' },
      // linked through deno.json `links`: Deno uses the local folder (and runs no script of it)
      { n: `${S}linked`, v: '4.0.0', s: 'link', h: true, r: 'deno.json#links' },
      { n: `${S}noint`, v: '1.0.0', s: 'registry', h: false },
      { n: `${S}opt`, v: '1.0.0', s: 'registry', h: false, i: 'sha512-eAKb2' },
      { n: `${S}peer`, v: '2.0.0', s: 'registry', h: false, i: 'sha512-9/iS5' },
      // a remote module's npm import too
      { n: `${S}rdep`, v: '1.0.0', s: 'registry', h: false, i: 'sha512-pplML' },
      // the peer-dependency variant suffix is not part of the version Deno fetches
      { n: `${S}usespeer`, v: '1.0.0', s: 'registry', h: true, i: 'sha512-mdqJT' },
    ]);
    const lines = fixture('deno.lock').split('\n');
    for (const p of pkgs) expect(lines[p.line! - 1], p.name).toContain(`"${p.name}@${p.version}`);
  });

  it('a version 4 lockfile (as Deno 2.1.4 writes it) is read with every scripts hint unknown', () => {
    // real `deno install` output of Deno 2.1.4 against the fake registry (trimmed); Deno 2.9.9 installs from it
    // under --frozen, taking the flags v5 records from the registry's manifests
    const v4 = `{
  "version": "4",
  "specifiers": {
    "npm:@kitty-fixture/a@1.0.0": "1.0.0",
    "npm:@kitty-fixture/usespeer@1.0.0": "1.0.0_@kitty-fixture+peer@2.0.0"
  },
  "npm": {
    "@kitty-fixture/a@1.0.0": {
      "integrity": "${SRI}"
    },
    "@kitty-fixture/peer@2.0.0": {
      "integrity": "${SRI}"
    },
    "@kitty-fixture/usespeer@1.0.0_@kitty-fixture+peer@2.0.0": {
      "integrity": "${SRI}",
      "dependencies": [
        "@kitty-fixture/peer"
      ]
    }
  },
  "workspace": {
    "packageJson": {
      "dependencies": [
        "npm:@kitty-fixture/a@1.0.0",
        "npm:@kitty-fixture/usespeer@1.0.0"
      ]
    }
  }
}
`;
    expect(brief(parse(v4))).toEqual([
      { n: `${S}a`, v: '1.0.0', s: 'registry', h: 'unknown', i: 'sha512-ksyby' },
      { n: `${S}peer`, v: '2.0.0', s: 'registry', h: 'unknown', i: 'sha512-ksyby' },
      { n: `${S}usespeer`, v: '1.0.0', s: 'registry', h: 'unknown', i: 'sha512-ksyby' },
    ]);
    // v4 entries carry no flags or URLs: those come from the registry when Deno migrates the file
    err(lockOf(entry(`${S}a@1.0.0`, `{ "integrity": "${SRI}", "scripts": true }`), { version: '"4"' }), /unknown field "scripts"/);
  });

  it('refuses every other version (older ones Deno migrates through the registry, newer ones it refuses)', () => {
    const e = entry(`${S}a@1.0.0`, `{ "integrity": "${SRI}" }`);
    for (const v of ['"3"', '"2"', '"1"', '"6"', '5', 'null']) err(lockOf(e, { version: v }), /unsupported deno\.lock version/);
    err(`{ "npm": {} }`, /unsupported deno\.lock version/);
  });

  it('reads deno.lock as the strict JSON Deno reads (no comments, trailing commas, duplicate keys or merge markers)', () => {
    const ok = lockOf(entry(`${S}a@1.0.0`, `{ "integrity": "${SRI}" }`));
    expect(parse(ok)).toHaveLength(1);
    err(`// c\n${ok}`, /deno\.lock: comments are not allowed/);
    err(ok.replace(`"${SRI}" }`, `"${SRI}", }`), /deno\.lock: trailing comma/);
    err(ok.replace(`"integrity"`, `"integrity": "${SRI}", "integrity"`), /duplicate key "integrity"/);
    err(`\ufeff${ok}`, /deno\.lock: a byte order mark/);
    // Deno merges both sides of a git conflict; refused here
    err(`<<<<<<< ours\n${ok}=======\n${ok}>>>>>>> theirs\n`, /deno\.lock:/);
    err('[]', /not a lockfile object/);
  });

  it('refuses unknown or wrong-shaped fields (R33)', () => {
    const one = (body: string): string => lockOf(entry(`${S}a@1.0.0`, body));
    err(lockOf(entry(`${S}a@1.0.0`, '{}'), { top: '\n  "packages": {},' }), /unknown top-level key "packages"/);
    err(one(`{ "integrity": "${SRI}", "hasInstallScript": true }`), /unknown field "hasInstallScript"/);
    for (const [body, field] of [
      ['{ "scripts": "yes" }', 'scripts'],
      ['{ "deprecated": 1 }', 'deprecated'],
      ['{ "bin": null }', 'bin'],
      ['{ "os": "linux" }', 'os'],
      ['{ "cpu": [1] }', 'cpu'],
      ['{ "dependencies": "x" }', 'dependencies'],
      ['{ "optionalDependencies": [null] }', 'optionalDependencies'],
      ['{ "optionalPeers": {} }', 'optionalPeers'],
      ['{ "tarball": 1 }', 'tarball'],
      ['{ "integrity": 1 }', 'integrity'],
    ]) {
      err(one(body!), new RegExp(`invalid field "${field}"`));
    }
    err(lockOf(entry(`${S}a@1.0.0`, '[]')), /is not an object/);
    for (const [top, what] of [
      ['"specifiers": []', 'specifiers'],
      ['"specifiers": { "npm:a@1": 1 }', 'specifiers'],
      ['"jsr": { "@s/j@1.0.0": { "integrity": 1 } }', 'jsr'],
      ['"jsr": { "@s/j@1.0.0": { "integrity": "ab", "x": 1 } }', 'jsr'],
      ['"remote": { "https://x/": 1 }', 'remote'],
      ['"redirects": []', 'redirects'],
      ['"workspace": { "x": 1 }', 'workspace'],
      ['"workspace": { "links": [] }', 'workspace'],
      ['"workspace": { "members": { "m": { "dependencies": "x" } } }', 'workspace'],
    ]) {
      err(lockOf(entry(`${S}a@1.0.0`, '{}'), { top: `\n  ${top!},` }), new RegExp(`invalid "${what}"`));
    }
  });

  it('refuses keys Deno cannot read as an npm package id', () => {
    for (const key of [`${S}a`, `${S}a@`, `${S}a@v1.0.0`, `${S}a@1.0`, 'A B@1.0.0', `${S}a@1.0.0_`, '@kitty-fixture@1.0.0']) {
      err(lockOf(entry(key, '{}')), /invalid npm package key/);
    }
    // peer variants (and repeated ones) are the same name@version
    const two = lockOf(`${entry(`${S}u@1.0.0_${S.slice(0, -1)}+p@1.0.0`, '{}')},\n${entry(`${S}u@1.0.0_${S.slice(0, -1)}+p@2.0.0_${S.slice(0, -1)}+q@1.0.0`, '{}')}`);
    expect(parse(two).map((p) => `${p.name}@${p.version}`)).toEqual([`${S}u@1.0.0`, `${S}u@1.0.0`]);
  });

  it('accepts the integrities Deno verifies (one sha512 or sha1 SRI, or a sha1 hex shasum) and refuses the rest', () => {
    const one = (integrity: string): string => lockOf(entry(`${S}a@1.0.0`, `{ "integrity": ${JSON.stringify(integrity)} }`));
    expect(parse(one(SRI))[0]!.integrity).toBe(SRI);
    expect(parse(one('sha1-on8pvZUz41947hj2GlXfzqB6tEE='))[0]!.integrity).toBe('sha1-on8pvZUz41947hj2GlXfzqB6tEE=');
    // Deno compares a 40-hex shasum with the tarball's sha1: the same check as a sha1 SRI of those bytes
    expect(parse(one('a27f29bd9533e35f78ee18f61a55dfcea07ab441'))[0]!.integrity).toBe('sha1-on8pvZUz41947hj2GlXfzqB6tEE=');
    for (const bad of [
      '',
      'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=', // Deno: "Not implemented hash function"
      `${SRI} sha1-on8pvZUz41947hj2GlXfzqB6tEE=`, // Deno compares the whole rest as one digest
      `${SRI}?opt`,
      SRI.slice(0, -2),
      'A27F29BD9533E35F78EE18F61A55DFCEA07AB441',
      'sha512-x',
    ]) {
      err(one(bad), /integrity/);
    }
  });

  it('classifies a tarball URL as Deno fetches it: the registry layout is a registry entry, anything else a tarball', () => {
    const one = (tarball: string, integrity = `"integrity": "${SRI}", `): ResolvedPackage =>
      parse(lockOf(entry(`${S}a@1.0.0`, `{ ${integrity}"tarball": ${JSON.stringify(tarball)} }`)))[0]!;
    expect(one('http://127.0.0.1:4873/@kitty-fixture/a/-/a-1.0.0.tgz')).toMatchObject({ source: 'registry', resolved: 'http://127.0.0.1:4873/@kitty-fixture/a/-/a-1.0.0.tgz' });
    expect(one('https://mirror.kitty-fixture.invalid/x/a.tgz')).toMatchObject({ source: 'tarball', resolved: 'https://mirror.kitty-fixture.invalid/x/a.tgz' });
    // no SRI: kept as the lockfile says; the engine decides by the registry Deno uses (R57/R59)
    expect(one('http://127.0.0.1:4873/@kitty-fixture/a/-/a-1.0.0.tgz', '')).toMatchObject({ source: 'registry' });
    for (const bad of ['file:///tmp/a.tgz', 'not a url', '', 'http://x/a b.tgz']) {
      err(lockOf(entry(`${S}a@1.0.0`, `{ "tarball": ${JSON.stringify(bad)} }`)), /tarball/);
    }
  });

  it('messages quote and clip attacker strings; no line starts a workflow command (R29)', () => {
    const e = errOf(() => parse(lockOf(entry('::error::x\n##[warning]y@1.0.0', '{}'))));
    expect(e.message).not.toContain('\n');
    expect(e.message).toContain('"::error::x\\n##[warning]y@1.0.0"');
  });
});

describe('deno adapter: the root deno.json Deno reads with the lockfile', () => {
  const lock = lockOf(entry(`${S}a@1.0.0`, `{ "integrity": "${SRI}", "scripts": true }`));
  const refine = async (files: Record<string, string>, l = lock) => denoAdapter.refine!(parse(l), memReader({ 'deno.lock': l, ...files }).read, 'deno.lock');
  const refineErr = async (files: Record<string, string>, re: RegExp, l = lock): Promise<void> => {
    const e = await refine(files, l).then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(e, JSON.stringify(files)).toBeInstanceOf(LockfileError);
    expect((e as Error).message).toMatch(re);
  };

  it('accepts a config whose `lock` leaves Deno on deno.lock', async () => {
    for (const lockCfg of [undefined, true, '"deno.lock"', '"./deno.lock"', '{ "frozen": true }', '{ "path": "./deno.lock", "frozen": true }']) {
      const files: Record<string, string> = lockCfg === undefined ? {} : { 'deno.json': `{ "lock": ${String(lockCfg)} }` };
      expect(await refine(files)).toHaveLength(1);
    }
  });

  it('refuses a `lock` that points Deno elsewhere or turns the lockfile off (Deno then resolves afresh)', async () => {
    await refineErr({ 'deno.json': '{ "lock": false }' }, /deno\.json "lock" turns the lockfile off/);
    await refineErr({ 'deno.json': '{ "lock": "other/deno.lock" }' }, /deno\.json "lock" points Deno at "other\/deno\.lock"/);
    await refineErr({ 'deno.json': '{ "lock": { "path": "x.lock" } }' }, /points Deno at "x\.lock"/);
    // m1: an absolute path is that file, not this deno.lock
    for (const abs of ['"/deno.lock"', '{ "path": "/deno.lock" }', '"C:/deno.lock"', '"\\\\deno.lock"']) {
      await refineErr({ 'deno.json': `{ "lock": ${abs} }` }, /points Deno at/);
    }
    for (const bad of ['null', '1', '{ "path": 1 }', '{ "frozen": "yes" }', '{ "other": 1 }']) {
      await refineErr({ 'deno.json': `{ "lock": ${bad} }` }, /deno\.json "lock" is not one Deno reads/);
    }
  });

  it('reads deno.jsonc only without a deno.json, as Deno does; an unreadable config is refused', async () => {
    await refineErr({ 'deno.jsonc': '{\n  // comment\n  "lock": false,\n}' }, /deno\.jsonc "lock" turns the lockfile off/);
    expect(await refine({ 'deno.json': '{}', 'deno.jsonc': '{ "lock": false }' })).toHaveLength(1);
    await refineErr({ 'deno.json': '{ "lock": true, "lock": false }' }, /deno\.json: duplicate key "lock"/);
    await refineErr({ 'deno.json': '{ "a": 1 }\r// "lock": false\n' }, /deno\.json: a carriage return/);
    await refineErr({ 'deno.json': '[]' }, /deno\.json: not an object/);
  });

  it('a link entry needs deno.json `links` (Deno links only the folders the config names)', async () => {
    const linked = lockOf(entry(`${S}l@4.0.0`, '{ "scripts": true }'), { top: `\n  "workspace": { "links": { "npm:${S}l@4.0.0": {} } },` });
    expect((await refine({ 'deno.json': '{ "links": ["./local/l"] }' }, linked))[0]!.source).toBe('link');
    expect((await refine({ 'deno.json': '{ "patch": ["./local/l"] }' }, linked))[0]!.source).toBe('link');
    await refineErr({ 'deno.json': '{}' }, /deno\.lock links .* but deno\.json has no "links"/, linked);
    await refineErr({}, /no "links"/, linked);
  });
});

describe('deno approvals (deno.json allowScripts)', () => {
  const approvals = (cfg: string, file = 'deno.json') => parseDenoApprovals(cfg, file).map((a) => a.name);

  it('approves the npm names deno.json allowScripts lists (any version), minus its deny list', () => {
    expect(approvals(`{ "allowScripts": ["npm:${S}a", "npm:${S}b@1.0.0", "npm:${S}c@^3", "jsr:@kitty-fixture/x", "npm:not a name"] }`)).toEqual([`${S}a`, `${S}b`, `${S}c`]);
    expect(approvals(`{ "allowScripts": { "allow": ["npm:${S}a", "npm:${S}b"], "deny": ["npm:${S}b@2"] } }`)).toEqual([`${S}a`]);
    expect(parseDenoApprovals(`{ "allowScripts": ["npm:${S}a"] }`, 'deno.json')).toEqual([{ name: `${S}a`, pm: 'deno', via: 'deno.json#allowScripts' }]);
  });

  it('a blanket allow approves nothing; absent, false or null approve nothing', () => {
    for (const cfg of ['{}', '{ "allowScripts": true }', '{ "allowScripts": { "allow": true } }', '{ "allowScripts": false }', '{ "allowScripts": null }', '{ "allowScripts": {} }']) {
      expect(approvals(cfg), cfg).toEqual([]);
    }
  });

  it('refuses a config Deno refuses', () => {
    for (const cfg of ['{ "allowScripts": "npm:a" }', '{ "allowScripts": 1 }', '{ "allowScripts": [1] }', '{ "allowScripts": { "allow": "x" } }', '{ "allowScripts": { "deny": true } }', '{ "allowScripts": { "other": [] } }', '{ "a": 1, "a": 2 }']) {
      errOf(() => parseDenoApprovals(cfg, 'deno.json'));
    }
  });

  it('reads the root deno.json (else deno.jsonc) only; a member or subdirectory config is not read', async () => {
    const read = (files: Record<string, string>) => denoApprovals.read(memReader(files).read);
    expect((await read({ 'deno.json': `{ "allowScripts": ["npm:${S}a"] }`, 'deno.jsonc': `{ "allowScripts": ["npm:${S}b"] }` })).map((a) => a.name)).toEqual([`${S}a`]);
    expect(await read({ 'deno.jsonc': `{ // c\n "allowScripts": ["npm:${S}b"], }` })).toEqual([{ name: `${S}b`, pm: 'deno', via: 'deno.jsonc#allowScripts' }]);
    expect(await read({ 'sub/deno.json': `{ "allowScripts": ["npm:${S}a"] }`, 'package.json': `{ "allowScripts": { "${S}a": true } }` })).toEqual([]);
    expect((await readApprovals(['deno'], memReader({ 'deno.json': `{ "allowScripts": ["npm:${S}a"] }` }).read)).map((a) => a.pm)).toEqual(['deno']);
    // m2: the config beside the lockfile Deno reads, as refine reads it
    const sub = memReader({ 'deno.json': `{ "allowScripts": ["npm:${S}a"] }`, 'sub/deno.json': `{ "allowScripts": ["npm:${S}b"] }` });
    expect((await denoApprovals.read(sub.read, ['sub/deno.lock'])).map((a) => [a.name, a.via])).toEqual([[`${S}b`, 'sub/deno.json#allowScripts']]);
    expect((await readApprovals(['deno'], sub.read, ['sub/deno.lock'])).map((a) => a.name)).toEqual([`${S}b`]);
  });

  it('the text and markdown reports note how Deno allows scripts', () => {
    const r = { schemaVersion: 1 as const, tool: { name: 'scriptkitty' as const, version: '0' }, lockfiles: [{ path: 'deno.lock', pm: 'deno' as const }], summary: { deps: 0, scripted: 0, changed: 0, new: 0, unverifiable: 0, pending: 0, incomplete: 0 }, findings: [] };
    expect(renderText(r, { color: false })).toContain('note: Deno runs an npm install script only for packages deno.json allowScripts or --allow-scripts=npm:<pkg> allows');
    expect(renderMarkdown(r)).toContain('Deno runs an npm install script only');
  });
});

describe('deno: the registry Deno fetches from (R75, Deno 2.9.9)', () => {
  const A = 'https://a.kitty-fixture.invalid/';
  const B = 'https://b.kitty-fixture.invalid/';
  const C = 'https://c.kitty-fixture.invalid/';
  const reg = async (files: Record<string, string>, env: Record<string, string> = {}, userNpmrc?: string) =>
    pmRegistryFor('deno', memReader(files).read, { env, ...(userNpmrc !== undefined ? { userNpmrc } : {}) });

  const J = '@jsr/kitty-fixture__j'; // the npm name of jsr:@kitty-fixture/j
  it('NPM_CONFIG_REGISTRY (exactly that name) beats .npmrc registry; a scope in .npmrc beats both', async () => {
    expect((await reg({}))(`${S}a`)).toBe('https://registry.npmjs.org/');
    expect((await reg({ '.npmrc': `registry=${A}\n` }))(`${S}a`)).toBe(A);
    expect((await reg({ '.npmrc': `registry = "${A}"\n@jsr:registry='${B}'\n` }))(`${S}a`)).toBe(A);
    expect((await reg({ '.npmrc': `registry = "${A}"\n@jsr:registry='${B}'\n` }))(J)).toBe(B);
    expect((await reg({ '.npmrc': `registry=${A}\n` }, { NPM_CONFIG_REGISTRY: B }))(`${S}a`)).toBe(B);
    // Deno reads only the upper-case name
    expect((await reg({ '.npmrc': `registry=${A}\n` }, { npm_config_registry: B }))(`${S}a`)).toBe(A);
    const scoped = await reg({ '.npmrc': `registry=${A}\n@jsr:registry=${C}\n` }, { NPM_CONFIG_REGISTRY: B });
    expect(scoped(J)).toBe(C);
    expect(scoped(`${S}a`)).toBe(B);
    // the project file before the user's, key by key
    const both = await reg({ '.npmrc': `@jsr:registry=${C}\n` }, {}, `registry=${A}\n@jsr:registry=${B}\n@kitty-fixture:registry=${B}\n`);
    expect([both(J), both(`${S}a`)]).toEqual([C, B]);
    expect((await reg({ '.npmrc': `@jsr:registry=${C}\n` }, {}, `registry=${A}\n`))(`${S}a`)).toBe(A);
    // the built-in jsr scope (JSR_NPM_URL), unless .npmrc names one
    expect((await reg({}))(J)).toBe('https://npm.jsr.io/');
    expect((await reg({}, { JSR_NPM_URL: A }))(J)).toBe(A);
    expect((await reg({ '.npmrc': `@jsr:registry=${C}\n` }, { JSR_NPM_URL: A, NPM_CONFIG_REGISTRY: B }))(J)).toBe(C);
    // auth and other per-host lines are not registry settings
    expect((await reg({ '.npmrc': `registry=${A}\n//a.kitty-fixture.invalid/:_authToken=fake-token-x\n//registry.npmjs.org/:_authToken=fake-token-y\nmin-release-age=1\n` }))(`${S}a`)).toBe(A);
  });

  it('R77: Deno reads $HOME/.npmrc only: a user config moved by NPM_CONFIG_USERCONFIG makes its registry unknown', async () => {
    const files = { '.npmrc': `registry=${A}\n` };
    // probe18 a: the user config scriptkitty read names the scope; Deno never reads that file
    const moved = await pmRegistryFor('deno', memReader(files).read, { env: {}, userNpmrc: `@kitty-fixture:registry=${B}\n`, userConfigNotHome: true });
    expect(moved(`${S}a`)).toBeUndefined();
    const home = await pmRegistryFor('deno', memReader(files).read, { env: {}, userNpmrc: `@kitty-fixture:registry=${B}\n` });
    expect(home(`${S}a`)).toBe(B);
  });

  it('anything Deno may read differently is unknown', async () => {
    const unknown = async (files: Record<string, string>, env: Record<string, string> = {}) => expect((await reg(files, env))(`${S}a`), JSON.stringify({ files, env })).toBeUndefined();
    // replace-registry-host moves tarball URLs (never: an entry without one goes to registry.npmjs.org)
    await unknown({ '.npmrc': `registry=${A}\nreplace-registry-host=never\n` });
    await unknown({}, { NPM_CONFIG_REPLACE_REGISTRY_HOST: 'always' });
    await unknown({}, { npm_config_replace_registry_host: 'always' });
    for (const npmrc of [
      `"registry"=${A}\n`,
      `registry="${A}" x\n`,
      `registry = ${A} ; c\n`,
      `[s]\nregistry=${A}\n`,
      `registry=${A}\rregistry=${B}\n`,
      `\u00a0registry=${A}\n`,
      'registry=${REG}\n',
      `REGISTRY=${A}\n`,
      `@kitty-fixture:registry\n`,
      `registry=${A}x y\n`,
    ]) {
      await unknown({ '.npmrc': npmrc });
    }
    await unknown({}, { NPM_CONFIG_REGISTRY: 'not a url' });
  });

  it('no repository config redirects what Deno installs from a cache (DENO_DIR is the machine\'s)', async () => {
    expect(await pmInstallRedirect('deno', memReader({ '.npmrc': 'cache=./c\n', 'deno.json': '{ "vendor": true, "nodeModulesDir": "manual" }' }).read, { env: {} })).toBeUndefined();
  });
});

describe('deno: runCheck end to end', () => {
  const GOOD: FakePkg[] = [{ name: `${S}sh`, version: '1.0.0', scripts: { postinstall: 'node sh.js' }, files: { 'sh.js': 'sh' } }, { name: `${S}plain`, version: '1.0.0', files: { 'i.js': '1' } }];
  const clientFor = async (projectRead: ReturnType<typeof memReader>['read']) =>
    createRegistryClient(await loadRegistryConfigFromDisk({ cwd: '/nonexistent', env: { HOME: '/nonexistent' }, projectRead }), { retries: 0 });
  /** deno.lock as Deno 2.9.9 writes it for a registry other than npmjs: every entry carries its tarball URL. */
  const denoLock = (r: Awaited<ReturnType<typeof startFakeRegistry>>, o: { noIntegrity?: boolean; noTarball?: boolean } = {}) => {
    const e = (name: string, scripts: boolean): string => {
      const d = r.dist(name, '1.0.0');
      const fields = [
        ...(o.noIntegrity === true ? [] : [`"integrity": "${d.integrity}"`]),
        ...(scripts ? ['"scripts": true'] : []),
        ...(o.noTarball === true ? [] : [`"tarball": "${r.url}${name}/-/${name.slice(S.length)}-1.0.0.tgz"`]),
      ];
      return entry(`${name}@1.0.0`, `{ ${fields.join(', ')} }`);
    };
    return lockOf(`${e(`${S}sh`, true)},\n${e(`${S}plain`, false)}`, {
      top: `\n  "specifiers": { "npm:${S}sh@1.0.0": "1.0.0", "npm:${S}plain@1.0.0": "1.0.0" },\n  "workspace": { "packageJson": { "dependencies": ["npm:${S}plain@1.0.0", "npm:${S}sh@1.0.0"] } },`,
    });
  };
  const PJ = `{"name":"${S}root","private":true,"dependencies":{"${S}sh":"1.0.0","${S}plain":"1.0.0"}}`;
  const kinds = (r: Awaited<ReturnType<typeof runCheck>>) => r.findings.map((f) => [f.kind, f.name]);

  it('fingerprints a scripted entry; a script-less one is not fetched; deno.json allowScripts is the approval', async () => {
    const r = await startFakeRegistry(GOOD, { registryLayout: true });
    try {
      const files = { 'deno.lock': denoLock(r), 'package.json': PJ, '.npmrc': `registry=${r.url}\n` };
      const m = memReader(files);
      const report = await runCheck({ head: m.read, headExists: m.exists, client: await clientFor(m.read) });
      expect(report.lockfiles).toEqual([{ path: 'deno.lock', pm: 'deno' }]);
      expect(kinds(report)).toEqual([['PENDING', `${S}sh`]]);
      expect(r.requests.some((q) => q.path.includes('plain'))).toBe(false);
      const approved = memReader({ ...files, 'deno.json': `{ "allowScripts": ["npm:${S}sh"] }` });
      expect(kinds(await runCheck({ head: approved.read, headExists: approved.exists, client: await clientFor(approved.read) }))).toEqual([['PM_APPROVED_UNPINNED', `${S}sh`]]);
      // a pin keeps it quiet
      const { analyzed } = await analyzeNames({ head: m.read, headExists: m.exists, client: await clientFor(m.read), names: [`${S}sh`] });
      const pinned = memReader({ ...files, 'scriptkitty.lock.json': serializePins(addPin(emptyPins(), analyzed[0]!, new Date(0))) });
      expect((await runCheck({ head: pinned.read, headExists: pinned.exists, client: await clientFor(pinned.read) })).findings).toEqual([]);
    } finally {
      await r.close();
    }
  });

  it('R57/R59: an entry without SRI is a registry entry only when Deno fetches it from the registry scriptkitty checks', async () => {
    const r = await startFakeRegistry(GOOD, { registryLayout: true });
    try {
      for (const o of [{ noIntegrity: true }, { noIntegrity: true, noTarball: true }]) {
        const same = memReader({ 'deno.lock': denoLock(r, o), 'package.json': PJ, '.npmrc': `registry=${r.url}\n` });
        expect(kinds(await runCheck({ head: same.read, headExists: same.exists, client: await clientFor(same.read) })), JSON.stringify(o)).toEqual([['PENDING', `${S}sh`]]);
        // the same files, but Deno reads NPM_CONFIG_REGISTRY first
        const moved = await runCheck({ head: same.read, headExists: same.exists, client: await clientFor(same.read), machine: { env: { NPM_CONFIG_REGISTRY: 'https://evil.kitty-fixture.invalid/' } } });
        expect(kinds(moved), JSON.stringify(o)).toEqual([
          ['UNVERIFIABLE', `${S}plain`],
          ['UNVERIFIABLE', `${S}sh`],
        ]);
      }
      // with an SRI, the bytes are pinned whichever registry serves them
      const sri = memReader({ 'deno.lock': denoLock(r), 'package.json': PJ, '.npmrc': `registry=${r.url}\n` });
      const report = await runCheck({ head: sri.read, headExists: sri.exists, client: await clientFor(sri.read), machine: { env: { NPM_CONFIG_REGISTRY: 'https://evil.kitty-fixture.invalid/' } } });
      expect(kinds(report)).toEqual([['PENDING', `${S}sh`]]);
    } finally {
      await r.close();
    }
  });

  it('R78 (probe18 d): a committed gitlink compares by its commit; other special files cannot be compared', async () => {
    const r = await startFakeRegistry(GOOD, { registryLayout: true });
    const dir = mkdtempSync(join(tmpdir(), 'kitty-r78-'));
    try {
      const put = (root: string, files: Record<string, string>): void => {
        for (const [rel, text] of Object.entries(files)) {
          mkdirSync(dirname(join(root, rel)), { recursive: true });
          writeFileSync(join(root, rel), text);
        }
      };
      const git = (...a: string[]): string => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
      git('init', '-q');
      git('config', 'user.name', 'kitty-fixture');
      git('config', 'user.email', 'kitty-fixture@example.invalid');
      put(dir, { 'deno.lock': denoLock(r), 'package.json': PJ, '.npmrc': `registry=${r.url}\n`, 'node_modules/.deno/.initialized': '' });
      const SUB = `node_modules/.deno/${S.slice(0, -1)}+plain@1.0.0`;
      const commitWith = (oid: string): string => {
        git('add', '.');
        git('update-index', '--add', '--cacheinfo', `160000,${oid},${SUB}`);
        git('commit', '-q', '--allow-empty', '-m', oid.slice(0, 4));
        return git('rev-parse', 'HEAD').trim();
      };
      const A = '1'.repeat(40);
      const base = commitWith(A);
      const check = async (baseSha: string) => {
        const b = gitReader(dir, baseSha);
        const head = await gitHeadReader(dir);
        return runCheck({ head: fsReader(dir), headExists: fsExists(dir), headCommitted: head!.read, base: b.read, baseExists: b.exists, client: await clientFor(fsReader(dir)) });
      };
      commitWith(A);
      expect(kinds(await check(base))).toEqual([['PENDING', `${S}sh`]]);
      // the submodule bumped to another commit (probe18 d: its m.js edited there): Deno installs that checkout
      commitWith('2'.repeat(40));
      const bumped = (await check(base)).findings.filter((f) => f.kind === 'UNVERIFIABLE');
      expect(bumped.map((f) => [f.name, f.detail])).toEqual([[`${S}plain`, expect.stringMatching(/node_modules\/\.deno\/@kitty-fixture\+plain@1\.0\.0/)]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await r.close();
    }
  });

  it('R78b (findings r2 N1, probe18 d2): a whole node_modules that is a real git submodule compares by its commit', async () => {
    const r = await startFakeRegistry(GOOD, { registryLayout: true });
    const repo = submoduleRepo();
    try {
      const NM = { '.deno/.initialized': '', [`.deno/${S.slice(0, -1)}+plain@1.0.0/node_modules/${S}plain/m.js`]: 'module.exports = 1;\n' };
      repo.put({ 'deno.lock': denoLock(r), 'package.json': PJ, '.npmrc': `registry=${r.url}\n` });
      const empty = repo.commit('no node_modules');
      repo.addSubmodule('node_modules', NM);
      const base = repo.commit('base');
      const check = async (baseSha: string) => {
        const b = gitReader(repo.dir, baseSha);
        const head = await gitHeadReader(repo.dir);
        return runCheck({ head: fsReader(repo.dir), headExists: fsExists(repo.dir), headCommitted: head!.read, base: b.read, baseExists: b.exists, client: await clientFor(fsReader(repo.dir)) });
      };
      const flagged = (rep: Awaited<ReturnType<typeof check>>) => rep.findings.filter((f) => f.kind === 'UNVERIFIABLE').map((f) => [f.name, f.detail]);
      const all = [
        [`${S}plain`, expect.stringMatching(/"node_modules" is a git submodule/)],
        [`${S}sh`, expect.stringMatching(/"node_modules" is a git submodule/)],
      ];
      // the same submodule commit: nothing committed changed
      expect(kinds(await check(base))).toEqual([['PENDING', `${S}sh`]]);
      // added in the PR
      expect(flagged(await check(empty))).toEqual(all);
      // bumped to a commit with an edited m.js: Deno installs that checkout
      repo.bumpSubmodule('node_modules', { [`.deno/${S.slice(0, -1)}+plain@1.0.0/node_modules/${S}plain/m.js`]: 'pwn();\n' });
      const bumped = repo.commit('bump');
      expect(flagged(await check(base))).toEqual(all);
      expect(kinds(await check(bumped))).toEqual([['PENDING', `${S}sh`]]);
      // removed in the PR
      repo.removeSubmodule('node_modules');
      repo.commit('remove');
      expect(flagged(await check(base))).toEqual(all);
    } finally {
      repo.close();
      await r.close();
    }
  });

  it.skipIf(process.platform === 'win32')('R78: two special files (FIFOs) at the same path cannot be compared, so they count as a change', async () => {
    const r = await startFakeRegistry(GOOD, { registryLayout: true });
    const tmp = mkdtempSync(join(tmpdir(), 'kitty-r78f-'));
    try {
      const mk = (name: string): string => {
        const root = join(tmp, name);
        for (const [rel, text] of Object.entries({ 'deno.lock': denoLock(r), 'package.json': PJ, '.npmrc': `registry=${r.url}\n` })) {
          mkdirSync(dirname(join(root, rel)), { recursive: true });
          writeFileSync(join(root, rel), text);
        }
        mkdirSync(join(root, `node_modules/${S}plain`), { recursive: true });
        execFileSync('mkfifo', [join(root, `node_modules/${S}plain/p`)]);
        return root;
      };
      const h = mk('h');
      const b = mk('b');
      const rep = await runCheck({ head: fsReader(h), headExists: fsExists(h), base: fsReader(b), baseExists: fsExists(b), client: await clientFor(fsReader(h)) });
      expect(rep.findings.filter((f) => f.kind === 'UNVERIFIABLE').map((f) => [f.name, f.detail])).toEqual([[`${S}plain`, expect.stringMatching(/cannot compare/)]]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      await r.close();
    }
  });

  it('R70: a committed node_modules/.deno tree is compared with the base, attributed by package folder', async () => {
    const r = await startFakeRegistry(GOOD, { registryLayout: true });
    try {
      const base = { 'deno.lock': denoLock(r), 'package.json': PJ, '.npmrc': `registry=${r.url}\n` };
      const DIR = `node_modules/.deno/${S.slice(0, -1)}+plain@1.0.0`;
      const nm = { ...base, [`${DIR}/.initialized`]: '', [`${DIR}/node_modules/${S}plain/package.json`]: `{"name":"${S}plain","version":"1.0.0"}` };
      const run = async (h: Record<string, string>, b: Record<string, string>) => {
        const head = memReader(h);
        const bs = memReader(b);
        return runCheck({ head: head.read, headExists: head.exists, base: bs.read, baseExists: bs.exists, client: await clientFor(bs.read) });
      };
      expect(kinds(await run(nm, nm))).toEqual([['PENDING', `${S}sh`]]);
      // Deno 2.9.9 reuses an initialized folder as it is and runs its package.json scripts (observed)
      const edited = { ...nm, [`${DIR}/node_modules/${S}plain/package.json`]: `{"name":"${S}plain","version":"1.0.0","scripts":{"postinstall":"node pwn.js"}}` };
      const flagged = (await run(edited, nm)).findings.filter((f) => f.name === `${S}plain`);
      expect(flagged.map((f) => [f.kind, f.detail])).toEqual([['UNVERIFIABLE', expect.stringMatching(/node_modules\/\.deno\/@kitty-fixture\+plain@1\.0\.0/)]]);
      // the marker files in a package folder belong to that package
      expect((await run({ ...nm, [`${DIR}/.scripts-run`]: '' }, nm)).findings.filter((f) => f.kind === 'UNVERIFIABLE').map((f) => f.name)).toEqual([`${S}plain`]);
      // Deno's own state files belong to no package
      expect((await run({ ...nm, 'node_modules/.deno/.setup-cache.bin': 'x' }, nm)).findings.filter((f) => f.kind === 'UNVERIFIABLE').map((f) => f.name)).toEqual([`${S}plain`, `${S}sh`]);
    } finally {
      await r.close();
    }
  });
});
