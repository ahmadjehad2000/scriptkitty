import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bunApprovals, parseBunApprovals } from '../../src/approvals/bun.js';
import { readApprovals } from '../../src/approvals/index.js';
import { runCheck, runInit } from '../../src/core/engine.js';
import { addPin, emptyPins, isSourcePinned } from '../../src/core/pins.js';
import type { ResolvedPackage } from '../../src/core/model.js';
import { bunAdapter } from '../../src/lockfiles/bun.js';
import { detectLockfiles, registeredAdapters } from '../../src/lockfiles/detect.js';
import { LockfileError } from '../../src/lockfiles/types.js';
import { createRegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfig } from '../../src/registry/config.js';
import { pmInstallRedirect, pmRegistryFor } from '../../src/registry/effective.js';
import { startFakeRegistry } from '../fake-registry/server.js';
import { BUN_FIXTURE_DIR, PATCH_FILE, regenerateBunFixture } from '../fixtures/bun/regen.js';
import { memReader } from '../helpers/npm-project.js';

const fixture = (f: string): string => readFileSync(`${BUN_FIXTURE_DIR}/${f}`, 'utf8');
const lock = fixture('bun.lock');
const manifest = fixture('package.json');
const S = '@kitty-fixture/';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const SRI = 'sha512-ywiwu6kGR+dfjoCy/30YnPS0seoVVxHCCc+TRgva/imNdngb9inSUsm4fE76n1XTc1rurWUBBhd/BluP+9sjEw==';
const parse = (c: string): ResolvedPackage[] => bunAdapter.parse(c, 'bun.lock');
const addPinOrEmpty = (pkg: ResolvedPackage) => {
  try {
    return addPin(emptyPins(), { pkg, scripted: 'unknown' }, new Date(0));
  } catch {
    return emptyPins();
  }
};

/** A minimal bun.lock with the given `packages` entries (raw JSONC text) and root dependencies. */
const doc = (entries: string, o: { top?: string; workspaces?: string } = {}): string =>
  `{\n  "lockfileVersion": 1,\n  "workspaces": ${o.workspaces ?? '{ "": { "name": "@kitty-fixture/root" } }'},${o.top ?? ''}\n  "packages": {\n${entries}\n  }\n}\n`;
const npmEntry = (o: { key?: string; ident?: string; slot?: string; meta?: string; integrity?: string } = {}): string =>
  `    ${JSON.stringify(o.key ?? `${S}a`)}: [${JSON.stringify(o.ident ?? `${S}a@1.1.0`)}, ${o.slot ?? '""'}, ${o.meta ?? '{}'}, ${o.integrity ?? JSON.stringify(SRI)}],`;

const err = (c: string, re: RegExp): void => {
  let e: unknown;
  try {
    parse(c);
  } catch (x) {
    e = x;
  }
  expect(e, c).toBeInstanceOf(LockfileError);
  expect((e as Error).message).toMatch(re);
  for (const l of (e as Error).message.split('\n')) expect(l.startsWith('::') || l.startsWith('##[')).toBe(false);
};
const brief = (pkgs: ResolvedPackage[]) =>
  pkgs.map((p) => {
    const o: Record<string, unknown> = { n: p.name, v: p.version, s: p.source, h: p.hasInstallScript };
    if (p.resolved !== undefined) o['r'] = p.resolved;
    if (p.integrity !== undefined) o['i'] = p.integrity.slice(0, 14);
    if (p.commit !== undefined) o['c'] = p.commit;
    return o;
  });

describe('bun adapter', () => {
  if (process.env['SCRIPTKITTY_REGEN_BUN'] === '1') {
    it('regenerates the real Bun 1.4.4 lockfile', async () => {
      await regenerateBunFixture();
    }, 60_000);
  }

  it('is registered for bun.lock', async () => {
    expect(registeredAdapters()).toContain(bunAdapter);
    expect(bunAdapter.pm).toBe('bun');
    expect(bunAdapter.filenames).toEqual(['bun.lock']);
    const m = memReader({ 'bun.lock': lock, 'package.json': manifest });
    const found = await detectLockfiles(m.read, m.exists);
    expect(found.map((f) => [f.path, f.adapter.pm])).toEqual([['bun.lock', 'bun']]);
  });

  it('classifies the real Bun 1.4.4 lockfile by what Bun fetches (R62)', () => {
    const G = '492dc0fea3d4fd2af73cde3b5378eb0c7a3fef21';
    expect(brief(parse(lock))).toEqual([
      { n: `${S}a`, v: '1.1.0', s: 'registry', h: 'unknown', i: 'sha512-ywiwu6k' },
      // npm alias: Bun fetches the real name
      { n: `${S}b`, v: '2.0.0', s: 'registry', h: 'unknown', i: 'sha512-yDkUz7E' },
      { n: `${S}c`, v: '3.0.0', s: 'registry', h: true, i: 'sha512-S3fTs/n' },
      { n: `${S}dir`, v: 'file:local/dir', s: 'file', h: true, r: 'file:local/dir' },
      // a full URL in the registry slot is what Bun downloads; not the registry layout → tarball
      { n: `${S}flat`, v: '1.0.0', s: 'tarball', h: 'unknown', r: 'https://cdn.kitty-fixture.invalid/flat.tgz', i: 'sha512-IWAamo+' },
      // git: Bun checks out the third slot, never the ident's fragment
      { n: `${S}g`, v: `git+file:///kitty-fixture/g.git#${G}`, s: 'git', h: true, r: 'git+file:///kitty-fixture/g.git', c: G },
      // github: Bun downloads the ident's ref from the GitHub API and checks the SRI → a tarball pinned by integrity
      { n: `${S}gh`, v: 'github:kitty/gh#abc1234', s: 'tarball', h: true, r: 'github:kitty/gh#abc1234', i: 'sha512-vRSdZp4' },
      { n: `${S}a`, v: 'http://127.0.0.1:4873/@kitty-fixture/a/-/a-1.1.0.tgz', s: 'tarball', h: 'unknown', r: 'http://127.0.0.1:4873/@kitty-fixture/a/-/a-1.1.0.tgz', i: 'sha512-ywiwu6k' },
      // link: Bun builds linked packages (their trusted scripts run), so it is a local source, not a skipped link
      { n: `${S}linked`, v: 'link:./local/linked', s: 'file', h: 'unknown', r: 'link:./local/linked' },
      { n: `${S}m`, v: '1.0.0', s: 'registry', h: true, i: 'sha512-b7gj4nt' },
      { n: `${S}mirror`, v: '1.0.0', s: 'registry', h: 'unknown', r: 'https://mirror.kitty-fixture.invalid/@kitty-fixture/mirror/-/mirror-1.0.0.tgz', i: 'sha512-SjWtsrQ' },
      // no integrity: Bun downloads it unverified from its own registry (the engine's R57 step decides)
      { n: `${S}noint`, v: '1.0.0', s: 'registry', h: 'unknown' },
      { n: `${S}opt`, v: '1.0.0', s: 'registry', h: 'unknown', i: 'sha512-eAKb29t' },
      { n: `${S}peer`, v: '1.0.0', s: 'registry', h: 'unknown', i: 'sha512-d/ra+iW' },
      { n: `${S}s`, v: '1.0.0', s: 'registry', h: true, i: 'sha512-VIcJbE3' },
      { n: `${S}tgz`, v: './local/t-1.0.0.tgz', s: 'file', h: 'unknown', r: 'file:./local/t-1.0.0.tgz', i: 'sha512-fZFI3V3' },
      { n: `${S}ws`, v: 'workspace:packages/ws', s: 'workspace', h: 'unknown', r: 'workspace:packages/ws' },
      // `m/dep` is bundled: Bun neither downloads it nor runs its scripts
      { n: `${S}a`, v: '1.0.0', s: 'registry', h: true, i: 'sha512-ksybybX' },
    ]);
  });

  it('records the line of each packages key', () => {
    const pkgs = parse(lock);
    const lines = lock.split('\n');
    for (const p of pkgs) {
      expect(p.line, p.name).toBeDefined();
      expect(lines[p.line! - 1]!.trimStart().startsWith('"')).toBe(true);
    }
    expect(lines[pkgs[0]!.line! - 1]).toContain(`"${S}a": ["${S}a@1.1.0"`);
    expect(lines[pkgs.at(-1)!.line! - 1]).toContain(`"${S}ws/${S}a"`);
  });

  it('a registry slot is fetched as written: registry layout → registry with that URL; other http(s) URL → tarball', () => {
    const one = (slot: string): ResolvedPackage => parse(doc(npmEntry({ slot: JSON.stringify(slot) })))[0]!;
    expect(one('')).toMatchObject({ source: 'registry', version: '1.1.0' });
    expect(one('').resolved).toBeUndefined();
    expect(one(`https://r.invalid/sub/${S}a/-/a-1.1.0.tgz`)).toMatchObject({ source: 'registry', resolved: `https://r.invalid/sub/${S}a/-/a-1.1.0.tgz` });
    for (const url of [
      'https://r.invalid/-/a-1.1.0.tgz',
      `https://r.invalid/${S}b/-/b-1.1.0.tgz`,
      `https://r.invalid/${S}a/-/a-1.0.0.tgz`,
      `http://u:p@r.invalid/${S}a/-/a-1.1.0.tgz`,
      `https://r.invalid/${S}a/-/a-1.1.0.tgz?x=1`,
      `https://r.invalid\\@evil.invalid/${S}a/-/a-1.1.0.tgz`,
      `https://r.invalid/${S}a/-/a-1.1.0.tgz#x`,
      'https://r.invalid/',
    ]) {
      expect(one(url), url).toMatchObject({ source: 'tarball', resolved: url });
    }
  });

  it('refuses a registry slot Bun refuses to download (not "", not http:// or https://)', () => {
    for (const slot of ['./local/t.tgz', 'file:./t.tgz', 'git+https://h.invalid/x.git', 'ftp://h.invalid/x.tgz', 'HTTP://h.invalid/x.tgz', ' https://h.invalid/x.tgz', 'https:/h.invalid/x.tgz']) {
      err(doc(npmEntry({ slot: JSON.stringify(slot) })), /registry slot/);
    }
  });

  it('integrity: one canonical SRI of sha1/256/384/512 (what Bun writes and checks), or "" (Bun checks nothing)', () => {
    const one = (integrity: string): ResolvedPackage => parse(doc(npmEntry({ integrity: JSON.stringify(integrity) })))[0]!;
    expect(one('').integrity).toBeUndefined();
    for (const i of [SRI, 'sha1-+maOZg2JoLXdEJeG5nLlCNifdP8=', 'sha256-iwURXYJort+Kg0emYbJ80pnyNO0usZXe5ZxzLCRX/Zg=', 'sha384-32XfUJRckYH64SyTjYzVPMjbNizkITyONf7jNBcEO9G/JZbkqykpZopPLwAFj9lG']) {
      expect(one(i).integrity, i).toBe(i);
    }
    // Bun 1.4.4 refuses the lockfile for these (and then re-resolves it) or reads a multi-token value differently
    for (const i of ['md5-AAAA', 'hello', `${SRI} ${SRI}`, `sha1-+maOZg2JoLXdEJeG5nLlCNifdP8= ${SRI}`, 'sha512-K2v2OUo8', `${SRI}?foo`, ` ${SRI}`, 'sha512-', 'SHA512-' + SRI.slice(7), SRI.replace('==', '=')]) {
      err(doc(npmEntry({ integrity: JSON.stringify(i) })), /integrity/);
    }
  });

  it('versions: only a strict semver Bun reads verbatim (Bun normalizes "v1.1.0", "=1.1.0", "01.1.0", "1.1.0 ")', () => {
    expect(parse(doc(npmEntry({ ident: `${S}a@1.0.0-beta.1` })))[0]!.version).toBe('1.0.0-beta.1');
    for (const v of ['1.1.0 ', 'v1.1.0', '=1.1.0', '01.1.0', '1.1.0+b', '^1.1.0', '1.1', '1.1.x', '1.1.0 // x', 'npm:1.1.0', 'latest', '']) {
      err(doc(npmEntry({ ident: `${S}a@${v}` })), /ident|version|resolution/);
    }
  });

  it('idents and keys must be package names Bun can install', () => {
    for (const ident of [`${S}a`, '@kitty-fixture@1.0.0', `${S}a/b@1.0.0`, ' x@1.0.0', '@/a@1.0.0', `root:`, `${S}a@root:`, `${S}a@catalog:`]) {
      err(doc(npmEntry({ ident })), /ident|resolution|name/);
    }
    for (const key of ['', '@kitty-fixture', `${S}a/`, `/${S}a`, `${S}a//${S}b`, 'A B', `${S}a/@kitty-fixture`]) err(doc(npmEntry({ key })), /key/);
    expect(parse(doc(npmEntry({ key: `${S}x/${S}y/z` })))[0]!.name).toBe(`${S}a`);
  });

  it('refuses every tuple shape Bun 1.4.4 does not write (R62)', () => {
    const bad: [string, RegExp][] = [
      [`["${S}a@1.1.0", "", {}]`, /4 elements/],
      [`["${S}a@1.1.0", "", {}, "${SRI}", "x"]`, /4 elements/],
      [`["${S}a@1.1.0", 0, {}, "${SRI}"]`, /registry slot/],
      [`["${S}a@1.1.0", null, {}, "${SRI}"]`, /registry slot/],
      [`["${S}a@1.1.0", "", [], "${SRI}"]`, /metadata/],
      [`["${S}a@1.1.0", "", {}, 5]`, /integrity/],
      [`{"a": 1}`, /array/],
      [`[]`, /ident/],
      [`[5]`, /ident/],
      [`["${S}d@file:local/dir"]`, /2 elements/],
      [`["${S}d@file:local/dir", {}, "x"]`, /2 elements/],
      [`["${S}d@link:./x", {}, ""]`, /2 elements/],
      [`["${S}w@workspace:packages/w", {}]`, /1 element/],
      [`["${S}g@git+https://h.invalid/g.git#${SHA}", {}]`, /3 elements/],
      [`["${S}g@git+https://h.invalid/g.git#${SHA}", {}, 5]`, /commit/],
      [`["${S}g@github:o/r#abc", {}, "o-r-abc"]`, /4 elements/],
      [`["${S}g@github:o/r#abc", {}, 5, "${SRI}"]`, /github/],
      [`["${S}t@https://h.invalid/t.tgz", {}]`, /3 elements/],
      [`["${S}t@./t.tgz", {}]`, /3 elements/],
    ];
    for (const [tuple, re] of bad) err(doc(`    "${S}a": ${tuple},`), re);
  });

  it('metadata: only the fields Bun writes, with the types Bun writes', () => {
    const ok = '{ "dependencies": { "x": "1" }, "optionalDependencies": {}, "peerDependencies": {}, "optionalPeers": ["x"], "os": "!win32", "cpu": ["x64"], "libc": "glibc", "bin": { "b": "c.js" }, "binDir": "bin", "hasInstallScript": true }';
    expect(parse(doc(npmEntry({ meta: ok })))[0]!.hasInstallScript).toBe(true);
    for (const meta of ['{ "hasInstallScript": false }', '{ "hasInstallScript": "true" }', '{ "bundled": false }', '{ "foo": 1 }', '{ "os": 5 }', '{ "os": [5] }', '{ "dependencies": { "x": 1 } }', '{ "bin": "x" }', '{ "optionalPeers": "x" }', '{ "deprecated": "x" }']) {
      err(doc(npmEntry({ meta })), /metadata|field/);
    }
  });

  it('bundled: skipped only under an npm or remote-tarball parent whose tarball ships it (C1); else installed', () => {
    const child = (parentKey: string, meta = '{ "bundled": true, "hasInstallScript": true }') =>
      npmEntry({ key: `${parentKey}/${S}d`, ident: `${S}d@1.0.0`, meta });
    const ws = '{ "": { "name": "@kitty-fixture/root" }, "packages/w": { "name": "@kitty-fixture/w" } }';
    // Bun 1.4.4 neither downloads nor runs a bundled entry nested under a registry or remote-tarball package
    expect(parse(doc(`${npmEntry()}\n${child(`${S}a`)}`)).map((p) => p.name)).toEqual([`${S}a`]);
    expect(parse(doc(`    "${S}t": ["${S}t@https://h.invalid/t.tgz", {}, "${SRI}"],\n${child(`${S}t`)}`)).map((p) => p.name)).toEqual([`${S}t`]);
    // under a workspace member Bun downloads it and runs its script (reviewer e2e c4head): reported
    const underWs = parse(doc(`    "${S}w": ["${S}w@workspace:packages/w"],\n${child(`${S}w`)}`, { workspaces: ws }));
    expect(underWs.map((p) => [p.name, p.source, p.hasInstallScript])).toEqual([
      [`${S}w`, 'workspace', 'unknown'],
      [`${S}d`, 'registry', true],
    ]);
    // any other parent (file:, link:, git, github, local tarball, missing): reported (more findings, never fewer)
    for (const parent of [
      `    "${S}p": ["${S}p@file:local/p", {}],`,
      `    "${S}p": ["${S}p@link:./local/p", {}],`,
      `    "${S}p": ["${S}p@git+https://h.invalid/p.git#${SHA}", {}, "${SHA}"],`,
      `    "${S}p": ["${S}p@github:o/p#abc1234", {}, "o-p-abc1234", "${SRI}"],`,
      `    "${S}p": ["${S}p@./local/p.tgz", {}, "${SRI}"],`,
      '',
    ]) {
      expect(parse(doc(`${parent}\n${child(`${S}p`)}`)).map((p) => p.name), parent).toContain(`${S}d`);
    }
    const top = doc(npmEntry({ meta: '{ "bundled": true, "hasInstallScript": true }' }));
    expect(parse(top)).toMatchObject([{ name: `${S}a`, source: 'registry', hasInstallScript: true }]);
  });

  it('git: pinned only by a 40-hex third slot (R34); the ident fragment is ignored', () => {
    const g = (ident: string, slot: string): ResolvedPackage => parse(doc(`    "${S}g": [${JSON.stringify(ident)}, {}, ${JSON.stringify(slot)}],`))[0]!;
    expect(g(`${S}g@git+ssh://git@h.invalid/g.git#main`, SHA)).toMatchObject({ source: 'git', commit: SHA, resolved: 'git+ssh://git@h.invalid/g.git' });
    expect(g(`${S}g@git+https://h.invalid/g.git`, SHA)).toMatchObject({ source: 'git', commit: SHA });
    for (const slot of ['main', SHA.slice(0, 7), SHA.toUpperCase(), `${SHA}0`, '']) expect(g(`${S}g@git+https://h.invalid/g.git#${SHA}`, slot).commit, slot).toBeUndefined();
  });

  it('github: with an SRI a tarball pinned by it; without one a git source with no commit (Bun downloads the ref unverified)', () => {
    const gh = (ident: string, integrity: string): ResolvedPackage => parse(doc(`    "${S}g": [${JSON.stringify(ident)}, {}, "o-r-abc1234", ${JSON.stringify(integrity)}],`))[0]!;
    expect(gh(`${S}g@github:o/r#abc1234`, SRI)).toMatchObject({ source: 'tarball', integrity: SRI, resolved: 'github:o/r#abc1234' });
    const noSri = gh(`${S}g@github:o/r#abc1234`, '');
    expect(noSri).toMatchObject({ source: 'git', resolved: 'github:o/r#abc1234' });
    expect(noSri.commit).toBeUndefined();
    expect(gh(`${S}g@github:o/r#${SHA}`, '')).toMatchObject({ source: 'git', commit: SHA });
    for (const ident of [`${S}g@github:o/r`, `${S}g@github:o#abc`, `${S}g@github:o/r/x#abc`, `${S}g@github:o/r#`, `${S}g@github:o r/r#abc`, `${S}g@github:o/r#a#b`]) {
      err(doc(`    "${S}g": [${JSON.stringify(ident)}, {}, "o-r-abc1234", "${SRI}"],`), /github/);
    }
  });

  it('remote and local tarballs: the URL or path in the ident; a remote one must end in .tgz or .tar.gz', () => {
    const t = (ident: string, integrity = SRI): ResolvedPackage => parse(doc(`    "${S}t": [${JSON.stringify(ident)}, {}, ${JSON.stringify(integrity)}],`))[0]!;
    expect(t(`${S}t@https://h.invalid/x/t.tar.gz`)).toMatchObject({ source: 'tarball', resolved: 'https://h.invalid/x/t.tar.gz', integrity: SRI });
    expect(t(`${S}t@local/t.tgz`)).toMatchObject({ source: 'file', resolved: 'file:local/t.tgz', integrity: SRI });
    expect(t(`${S}t@../outside/t.tgz`, '')).toMatchObject({ source: 'file', resolved: 'file:../outside/t.tgz' });
    expect(t(`${S}t@/abs/t.tgz`)).toMatchObject({ source: 'file' });
    for (const ident of [`${S}t@https://h.invalid/download?id=1`, `${S}t@https://github.com/o/r`, `${S}t@https://h.invalid/t.tgz#x`, `${S}t@./dir`, `${S}t@t.zip`]) {
      err(doc(`    "${S}t": [${JSON.stringify(ident)}, {}, "${SRI}"],`), /resolution|tarball/);
    }
  });

  it('workspace entries must name a path of the workspaces section; file:/link:/workspace: match case-sensitively (R50)', () => {
    const ws = '{ "": { "name": "@kitty-fixture/root" }, "packages/w": { "name": "@kitty-fixture/w", "version": "1.0.0" } }';
    expect(parse(doc(`    "${S}w": ["${S}w@workspace:packages/w"],`, { workspaces: ws }))).toMatchObject([{ source: 'workspace', resolved: 'workspace:packages/w' }]);
    err(doc(`    "${S}w": ["${S}w@workspace:packages/other"],`, { workspaces: ws }), /workspace/);
    err(doc(`    "${S}w": ["${S}w@workspace:"],`, { workspaces: ws }), /workspace/);
    for (const ident of [`${S}d@File:local/dir`, `${S}d@LINK:./x`, `${S}d@Workspace:packages/w`]) err(doc(`    "${S}d": [${JSON.stringify(ident)}, {}],`, { workspaces: ws }), /resolution/);
  });

  it('top level: the Bun 1.4.4 shape (lockfileVersion 1 or 2, known sections)', () => {
    const base = doc(npmEntry());
    expect(parse(base)).toHaveLength(1);
    for (const [from, to] of [
      ['"lockfileVersion": 1', '"lockfileVersion": "1"'],
      ['"lockfileVersion": 1', '"lockfileVersion": 0'],
      ['"lockfileVersion": 1', '"lockfileVersion": 3'],
      ['"lockfileVersion": 1', '"lockfileVersion": 1.5'],
      ['"lockfileVersion": 1,', ''],
      ['"workspaces": {', '"workspaces": [], "x": {'],
    ] as const) {
      err(base.replace(from, to), /lockfileVersion|workspaces|unknown/);
    }
    expect(parse(base.replace('"lockfileVersion": 1', '"lockfileVersion": 2, "configVersion": 1'))).toHaveLength(1);
    err(base.replace('"lockfileVersion": 1', '"lockfileVersion": 2, "configVersion": 2'), /configVersion/);
    err(base.replace('"lockfileVersion": 1,', '"lockfileVersion": 1, "foo": 1,'), /unknown/);
    err('[]', /object/);
    err(doc(npmEntry(), { top: '\n  "trustedDependencies": "x",' }), /trustedDependencies/);
    err(doc(npmEntry(), { top: '\n  "patchedDependencies": { "x@1.0.0": 5 },' }), /patchedDependencies/);
    err(doc(npmEntry(), { top: '\n  "overrides": [],' }), /overrides/);
    err(doc(npmEntry(), { workspaces: '{ "": { "name": 5 } }' }), /workspaces/);
    err(doc(npmEntry(), { workspaces: '{ "": { "dependencies": { "x": 5 } } }' }), /workspaces/);
    err(doc(npmEntry(), { workspaces: '{ "": { "foo": {} } }' }), /workspaces/);
    expect(parse(doc(npmEntry(), { top: '\n  "trustedDependencies": ["x"],\n  "overrides": { "x": "1" },\n  "catalog": { "x": "1" },\n  "catalogs": { "c": { "x": "1" } },' }))).toHaveLength(1);
  });

  it('JSONC: refuses what Bun refuses or reads differently (R61); accepts comments and trailing commas', () => {
    expect(parse(`// c\n${doc(npmEntry()).replace('"packages": {', '"packages": /* c */ {')}`)).toHaveLength(1);
    err(doc(`${npmEntry()}\n${npmEntry({ ident: `${S}a@1.0.0` })}`), /duplicate key/);
    err(doc(npmEntry({ meta: '{ "hasInstallScript": true, "hasInstallScript": true }' })), /duplicate key/);
    err(doc(npmEntry()).replace(`"${S}a@1.1.0"`, `'${S}a@1.1.0'`), /line/);
    err(`${doc(npmEntry())}x`, /after the root/);
  });

  it('an ident repeated under another key must repeat the tuple (Bun reads only the first); bundled may differ', () => {
    const nested = (o: { slot?: string; integrity?: string; meta?: string }) => npmEntry({ key: `${S}m/${S}a`, ...o });
    expect(parse(doc(`${npmEntry()}\n${nested({})}`))).toHaveLength(2);
    const m = npmEntry({ key: `${S}m`, ident: `${S}m@1.0.0` });
    expect(parse(doc(`${npmEntry()}\n${m}\n${nested({ meta: '{ "bundled": true }' })}`))).toHaveLength(2);
    err(doc(`${npmEntry()}\n${nested({ slot: `"https://r.invalid/${S}a/-/a-1.1.0.tgz"` })}`), /repeats the ident/);
    err(doc(`${npmEntry()}\n${nested({ integrity: '""' })}`), /repeats the ident/);
    err(doc(`${npmEntry()}\n${nested({ meta: '{ "hasInstallScript": true }' })}`), /repeats the ident/);
  });

  it('R61: a __proto__ packages key is an ordinary key, refused as a name', () => {
    err(doc(npmEntry({ key: '__proto__' })), /key/);
  });
});

describe('bun patchedDependencies (package.json, the only copy Bun obeys)', () => {
  const run = async (files: Record<string, string>): Promise<ResolvedPackage[]> => {
    const m = memReader(files);
    return bunAdapter.refine!(parse(files['bun.lock']!), m.read, 'bun.lock');
  };
  const PATCH = fixture(PATCH_FILE);

  it('turns every entry of a patched name into a file source bound to the patch content', async () => {
    const out = await run({ 'bun.lock': lock, 'package.json': manifest, [PATCH_FILE]: PATCH });
    const peer = out.filter((p) => p.name === `${S}peer`);
    expect(peer).toHaveLength(1);
    expect(peer[0]).toMatchObject({ source: 'file', version: '1.0.0', hasInstallScript: 'unknown' });
    expect(peer[0]!.integrity).toMatch(/^sha512-/);
    expect(peer[0]!.contentId).toMatch(/^patch:[0-9a-f]{64}$/);
    expect(peer[0]!.registryNote).toContain(PATCH_FILE);
    expect(out.filter((p) => p.name !== `${S}peer`)).toEqual(parse(lock).filter((p) => p.name !== `${S}peer`));
    const other = await run({ 'bun.lock': lock, 'package.json': manifest, [PATCH_FILE]: `${PATCH}\n+x` });
    expect(other.find((p) => p.name === `${S}peer`)!.contentId).not.toBe(peer[0]!.contentId);
  });

  it('obeys package.json even when bun.lock has no patchedDependencies, and ignores the bun.lock copy', async () => {
    const stripped = lock.replace(/  "patchedDependencies": \{[^}]*\},\n/, '');
    expect(stripped).not.toContain('patchedDependencies');
    expect((await run({ 'bun.lock': stripped, 'package.json': manifest, [PATCH_FILE]: PATCH })).find((p) => p.name === `${S}peer`)!.source).toBe('file');
    const noPatches = JSON.stringify({ ...JSON.parse(manifest), patchedDependencies: undefined });
    expect((await run({ 'bun.lock': lock, 'package.json': noPatches })).find((p) => p.name === `${S}peer`)!.source).toBe('registry');
  });

  it('a source pin binds the patch content', async () => {
    const out = await run({ 'bun.lock': lock, 'package.json': manifest, [PATCH_FILE]: PATCH });
    const peer = out.find((p) => p.name === `${S}peer`)!;
    const pins = addPin(emptyPins(), { pkg: peer, scripted: 'unknown' }, new Date(0));
    expect(isSourcePinned(pins, peer)).toBe(true);
    const changed = (await run({ 'bun.lock': lock, 'package.json': manifest, [PATCH_FILE]: `${PATCH} ` })).find((p) => p.name === `${S}peer`)!;
    expect(isSourcePinned(pins, changed)).toBe(false);
  });

  it('refuses a patch file it cannot read, or a patchedDependencies Bun would not read as written', async () => {
    const pj = (pd: unknown): string => JSON.stringify({ name: 'x', patchedDependencies: pd });
    for (const [files, re] of [
      [{ 'package.json': manifest }, /patch file/],
      [{ 'package.json': pj({ [`${S}peer@1.0.0`]: '../outside.patch' }) }, /patch file/],
      [{ 'package.json': pj({ [`${S}peer@1.0.0`]: '/abs.patch' }) }, /patch file/],
      [{ 'package.json': pj({ [`${S}peer@1.0.0`]: 5 }) }, /patchedDependencies/],
      [{ 'package.json': pj([]) }, /patchedDependencies/],
      [{ 'package.json': pj({ 'Not A Name@1.0.0': 'p.patch' }), 'p.patch': 'x' }, /patchedDependencies/],
      [{ 'package.json': pj({ [`${S}peer@1.0.0`]: 'p.patch' }), 'p.patch': 'bad \ufffd' }, /U\+FFFD/],
      [{ 'package.json': '{"name": "x", "name": "y"}' }, /duplicate key/],
    ] as const) {
      await expect(run({ 'bun.lock': lock, ...files }), JSON.stringify(files)).rejects.toThrow(re);
    }
    await expect(run({ 'bun.lock': lock, 'package.json': pj({ [`${S}peer@1.0.0`]: 'p.patch' }), 'p.patch': 'x' })).resolves.toBeDefined();
    await expect(run({ 'bun.lock': lock })).resolves.toEqual(parse(lock));
  });

  it('C4: a patched entry without an SRI is unpinnable (its bytes are pinned by nothing); with one it pins integrity + patch', async () => {
    const pj = JSON.stringify({ name: 'x', patchedDependencies: { [`${S}noint@1.0.0`]: 'p.patch', [`${S}a@1.1.0`]: 'p.patch' } });
    const out = await run({ 'bun.lock': lock, 'package.json': pj, 'p.patch': 'x' });
    const noint = out.find((p) => p.name === `${S}noint`)!;
    expect(noint).toMatchObject({ source: 'file' });
    expect(noint.unpinnable).toMatch(/no SRI/);
    expect(isSourcePinned(addPinOrEmpty(noint), noint)).toBe(false);
    expect(() => addPin(emptyPins(), { pkg: noint, scripted: 'unknown' }, new Date(0))).toThrow(/no SRI/);
    const a = out.find((p) => p.name === `${S}a` && p.integrity !== undefined && p.version === '1.1.0')!;
    expect(a.unpinnable).toBeUndefined();
    expect(isSourcePinned(addPin(emptyPins(), { pkg: a, scripted: 'unknown' }, new Date(0)), a)).toBe(true);
  });
});

describe('bun approvals (R64)', () => {
  it('package.json#trustedDependencies: each name is an approval; package.json may be JSONC', () => {
    expect(parseBunApprovals(manifest)).toEqual([
      { name: `${S}c`, pm: 'bun', via: 'package.json#trustedDependencies' },
      { name: `${S}dir`, pm: 'bun', via: 'package.json#trustedDependencies' },
    ]);
    expect(parseBunApprovals(`{ // c\n "trustedDependencies": ["${S}b", "${S}a",], }`).map((a) => a.name)).toEqual([`${S}a`, `${S}b`]);
    expect(parseBunApprovals('{}')).toEqual([]);
    // an explicit list replaces Bun's default list; the default list is never an approval
    expect(parseBunApprovals('{"trustedDependencies": []}')).toEqual([]);
  });

  it('only package.json counts: the bun.lock copy is ignored by Bun', async () => {
    const m = memReader({ 'bun.lock': lock, 'package.json': '{"name": "x"}' });
    expect(await readApprovals(['bun'], m.read)).toEqual([]);
    expect(await bunApprovals.read(memReader({}).read)).toEqual([]);
  });

  it('refuses what Bun refuses or might read otherwise', () => {
    for (const text of ['{"trustedDependencies": ["a", 5]}', '{"trustedDependencies": {"a": true}}', '{"trustedDependencies": null}', '{"trustedDependencies": "a"}', '{"trustedDependencies": ["a"], "trustedDependencies": []}', "{'trustedDependencies': ['a']}", '[']) {
      expect(() => parseBunApprovals(text), text).toThrow(LockfileError);
    }
  });

  it('names are kept verbatim (Bun matches the exact package name; a version or another case matches nothing)', () => {
    expect(parseBunApprovals(`{"trustedDependencies": ["${S}s@1.0.0", "@KITTY-fixture/s", "${S}s@1.0.0"]}`).map((a) => a.name)).toEqual(['@KITTY-fixture/s', `${S}s@1.0.0`]);
  });
});

describe('bun registry (R63): bunfig.toml, env, .npmrc as Bun 1.4.4 reads them', () => {
  const of = async (files: Record<string, string>, env: Record<string, string> = {}, userNpmrc?: string) =>
    pmRegistryFor('bun', memReader(files).read, { env, ...(userNpmrc !== undefined ? { userNpmrc } : {}) });
  const A = `${S}a`;

  it('bunfig [install] registry and [install.scopes], plain or inline-table forms', async () => {
    expect((await of({ 'bunfig.toml': '[install]\nregistry = "https://b.invalid"\n' }))(A)).toBe('https://b.invalid/');
    expect((await of({ 'bunfig.toml': "[install]\nregistry = 'https://b.invalid/x/' # c\n" }))(A)).toBe('https://b.invalid/x/');
    expect((await of({ 'bunfig.toml': '# c\n[install]\n  registry = { url = "https://b.invalid", token = "fake-token-x" }\r\n' }))(A)).toBe('https://b.invalid/');
    for (const scope of ['kitty-fixture', '"kitty-fixture"', '"@kitty-fixture"']) {
      const r = await of({ 'bunfig.toml': `[install]\nregistry = "https://b.invalid"\n\n[ install.scopes ]\n${scope} = "https://s.invalid"\nother = { url = "https://o.invalid" }\n` });
      expect(r(A), scope).toBe('https://s.invalid/');
      expect(r('@other/x'), scope).toBe('https://o.invalid/');
      expect(r('plain'), scope).toBe('https://b.invalid/');
    }
    // dotted keys, as Bun reads them (observed: `install.registry = …` at the top, `scopes.x = …` under [install])
    expect((await of({ 'bunfig.toml': 'install.registry = "https://b.invalid"\n' }))(A)).toBe('https://b.invalid/');
    expect((await of({ 'bunfig.toml': '[install]\nscopes . kitty-fixture = "https://s.invalid"\n' }))(A)).toBe('https://s.invalid/');
    expect((await of({ 'bunfig.toml': '[install.cache]\ndir = "/tmp/x"\nlist = [1, "a]"]\n[run]\nshell = "bun"\n' }))(A)).toBe('https://registry.npmjs.org/');
  });

  it('precedence: a scope (bunfig, then project .npmrc, then user .npmrc) beats any registry; env beats bunfig beats .npmrc', async () => {
    const bunfig = { 'bunfig.toml': '[install]\nregistry = "https://b.invalid"\n' };
    expect((await of({ ...bunfig, '.npmrc': 'registry=https://n.invalid\n' }))(A)).toBe('https://b.invalid/');
    expect((await of({ ...bunfig, '.npmrc': '@kitty-fixture:registry=https://n.invalid\n' }))(A)).toBe('https://n.invalid/');
    expect((await of({ 'bunfig.toml': '[install.scopes]\nkitty-fixture = "https://b.invalid"\n', '.npmrc': '@kitty-fixture:registry=https://n.invalid\n' }))(A)).toBe('https://b.invalid/');
    expect((await of(bunfig, { NPM_CONFIG_REGISTRY: 'https://e.invalid' }))(A)).toBe('https://e.invalid/');
    expect((await of(bunfig, { npm_config_registry: 'https://e.invalid' }))(A)).toBe('https://e.invalid/');
    expect((await of(bunfig, { BUN_CONFIG_REGISTRY: 'https://bun.invalid', NPM_CONFIG_REGISTRY: 'https://e.invalid' }))(A)).toBe('https://bun.invalid/');
    expect((await of({}, { NPM_CONFIG_REGISTRY: 'https://up.invalid', npm_config_registry: 'https://low.invalid' }))(A)).toBe('https://up.invalid/');
    expect((await of({ 'bunfig.toml': '[install.scopes]\nkitty-fixture = "https://b.invalid"\n' }, { BUN_CONFIG_REGISTRY: 'https://e.invalid' }))(A)).toBe('https://b.invalid/');
    expect((await of({ '.npmrc': 'registry=https://p.invalid\n' }, {}, '@kitty-fixture:registry=https://u.invalid\n'))(A)).toBe('https://u.invalid/');
    expect((await of({ '.npmrc': '@kitty-fixture:registry=https://p.invalid\n' }, {}, '@kitty-fixture:registry=https://u.invalid\n'))(A)).toBe('https://p.invalid/');
  });

  it('anything in bunfig.toml it cannot read with certainty makes every registry unknown', async () => {
    for (const toml of [
      'install = { registry = "https://b.invalid" }\n',
      'install.registry = "https://b.invalid"\n[install]\nregistry = "https://c.invalid"\n',
      '[install]\nscopes = { kitty-fixture = "https://b.invalid" }\n',
      '[install]\nregistry.url = "https://b.invalid"\n',
      '[install]\n"registry" = "https://b.invalid"\n',
      '[install]\nregistry = "$REG"\n',
      '[install]\nregistry = "${REG}"\n',
      '[install]\nregistry = "https://b.invalid\\u002f"\n',
      '[install]\nregistry = """https://b.invalid"""\n',
      '[install]\nregistry = { token = "fake-token-x" }\n',
      '[install]\nregistry = { url = "https://b.invalid", url = "https://c.invalid" }\n',
      '[install]\nregistry = "https://b.invalid"\nregistry = "https://c.invalid"\n',
      '[install]\nregistry = "https://b.invalid"\n[install]\n',
      '[install.scopes]\nKITTY-FIXTURE = "https://b.invalid"\n',
      '[install.scopes.kitty-fixture]\nurl = "https://b.invalid"\n',
      '["install"]\nregistry = "https://b.invalid"\n',
      '[[install]]\nregistry = "https://b.invalid"\n',
      '[Install]\nregistry = "https://b.invalid"\n',
      '[install]\nRegistry = "https://b.invalid"\n',
      '[install]\nregistry = "not a url"\n',
      '[install]\nregistry = 5\n',
      'x = """\n[install]\nregistry = "https://b.invalid"\n"""\n',
      'x = [\n"a",\n]\n',
      'x = "unterminated\n',
      'garbage line\n',
      '[install]\nregistry = "https://b.invalid" x\n',
    ]) {
      expect((await of({ 'bunfig.toml': toml }))(A), JSON.stringify(toml)).toBeUndefined();
    }
  });
});

describe('bun: repository .env files (R68) and redirected caches (R67), as Bun 1.4.4 loads them', () => {
  const of = async (files: Record<string, string>, env: Record<string, string> = {}) => pmRegistryFor('bun', memReader(files).read, { env });
  const redirect = async (files: Record<string, string>, env: Record<string, string> = {}) => pmInstallRedirect('bun', memReader(files).read, { env });
  const A = `${S}a`;
  const bunfig = { 'bunfig.toml': '[install]\nregistry = "https://b.invalid"\n' };

  it('R68 (C2): a registry key in a .env file Bun loads makes the registry unknown', async () => {
    for (const file of ['.env', '.env.local', '.env.production', '.env.production.local']) {
      for (const line of ['BUN_CONFIG_REGISTRY=https://e.invalid/', 'export NPM_CONFIG_REGISTRY="https://e.invalid/"', 'npm_config_registry = https://e.invalid/']) {
        expect((await of({ ...bunfig, [file]: `# x\n${line}\n` }))(A), `${file}: ${line}`).toBeUndefined();
      }
    }
    expect((await of({ ...bunfig, '.env': 'OTHER=1\n' }))(A)).toBe('https://b.invalid/');
  });

  it('R68b (I2): every root .env* file counts, whatever NODE_ENV scriptkitty runs with (Bun may run with another)', async () => {
    for (const file of ['.env.test', '.env.development', '.env.staging', '.env.test.local', '.env.ci']) {
      const files = { ...bunfig, [file]: 'BUN_CONFIG_REGISTRY=https://e.invalid/\n' };
      expect((await of(files))(A), file).toBeUndefined();
      expect((await of(files, { NODE_ENV: 'production' }))(A), file).toBeUndefined();
    }
    expect(await redirect({ '.env.test': 'BUN_INSTALL_CACHE_DIR=.kcache\n' })).toMatch(/package-manager cache redirected into the repository \(\.env\.test sets BUN_INSTALL_CACHE_DIR\)/);
    // only root files whose name starts with .env
    expect((await of({ ...bunfig, 'sub/.env': 'BUN_CONFIG_REGISTRY=https://e.invalid/\n', 'env.txt': 'BUN_CONFIG_REGISTRY=x\n' }))(A)).toBe('https://b.invalid/');
  });

  it('R67 (C3): a cache or global dir set by the repository (bunfig, .npmrc, .env) redirects every bun entry', async () => {
    expect(await redirect({ ...bunfig, '.env': 'OTHER=1\n', '.npmrc': 'registry=https://n.invalid\n' })).toBeUndefined();
    // R78a (findings r2 N2): GitLab's documented credential line is no redirect
    expect(await redirect({ ...bunfig, '.npmrc': '//${CI_SERVER_HOST}/api/v4/projects/${CI_PROJECT_ID}/packages/npm/:_authToken=${CI_JOB_TOKEN}\n' })).toBeUndefined();
    const cases: Record<string, string>[] = [
      { 'bunfig.toml': '[install.cache]\ndir = ".kcache"\n' },
      { 'bunfig.toml': '[install]\ncache = "./kc"\n' },
      { 'bunfig.toml': 'install.cache.dir = "kc"\n' },
      { 'bunfig.toml': '[install]\nglobalDir = "kg"\n' },
      { 'bunfig.toml': '[install]\n"c\\u0061che" = "kc"\n' },
      { '.npmrc': 'cache=./kc\n' },
      // R78 (I1): a key the package manager expands from the environment (${GITHUB_HEAD_REF} is the PR's) can be any key
      { '.npmrc': '${KITTY_K}=./kc\n' },
      { '.npmrc': 'x${KITTY_K}=./kc\n' },
      // R78a: only a per-host credential suffix is exempt
      { '.npmrc': '//${KITTY_H}/:x=./kc\n' },
      { '.npmrc': '//${KITTY_H}/:_authToken${KITTY_K}=./kc\n' },
      { '.npmrc': '${KITTY_K}//h/:_authToken=./kc\n' },
      { '.env': 'BUN_INSTALL_CACHE_DIR=.kcache\n' },
      { '.env.local': 'export BUN_INSTALL=./kb\n' },
      { '.env.production': 'BUN_INSTALL_GLOBAL_DIR=./kg\n' },
      { '.env': 'XDG_CACHE_HOME=./x\n' },
    ];
    for (const files of cases) {
      expect(await redirect(files), JSON.stringify(files)).toMatch(/package-manager cache redirected into the repository/);
    }
    // R67 extension: .env config keys that turn off what pins the bytes (observed: Bun 1.4.4 obeys both)
    expect(await redirect({ '.env': 'BUN_CONFIG_NO_VERIFY=1\n' })).toMatch(/BUN_CONFIG_NO_VERIFY/);
    expect(await redirect({ '.env.production.local': 'BUN_CONFIG_SKIP_LOAD_LOCKFILE=1\n' })).toMatch(/BUN_CONFIG_SKIP_LOAD_LOCKFILE/);
  });

  it('R67 (C3) end to end: an entry with an SRI is unverifiable and cannot be pinned when the cache is redirected', async () => {
    const r = await startFakeRegistry([{ name: `${S}a`, version: '1.1.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'x' } }], { registryLayout: true });
    try {
      const d = r.dist(`${S}a`, '1.1.0');
      const files = {
        'bun.lock': doc(npmEntry({ integrity: JSON.stringify(d.integrity), meta: '{ "hasInstallScript": true }' })),
        'package.json': JSON.stringify({ name: 'root' }),
        'bunfig.toml': `[install]\nregistry = "${r.url}"\n[install.cache]\ndir = ".kcache"\n`,
      };
      const m = memReader(files);
      const client = createRegistryClient(loadRegistryConfig({ files: { npmrc: [`registry=${r.url}`] }, env: {} }), { retries: 0 });
      const report = await runCheck({ head: m.read, headExists: m.exists, client });
      expect(report.findings.map((f) => [f.kind, f.name, f.detail])).toEqual([
        ['UNVERIFIABLE', A, expect.stringMatching(/cannot be pinned; package-manager cache redirected into the repository/)],
      ]);
      const init = await runInit({ head: m.read, headExists: m.exists, client, now: new Date(0) });
      expect(init.pending.map((a) => a.pkg.name)).toEqual([A]);
      expect(Object.keys(init.pins.sources)).toEqual([]);
    } finally {
      await r.close();
    }
  });
});

describe('bun end to end (engine)', () => {
  it('runCheck: a patched package and a registry entry without SRI from another registry are unverifiable', async () => {
    const r = await startFakeRegistry(
      [
        { name: `${S}a`, version: '1.1.0', files: { 'index.js': 'x' } },
        { name: `${S}n`, version: '1.0.0', files: { 'index.js': 'n' } },
      ],
      { registryLayout: true },
    );
    try {
      const d = r.dist(`${S}a`, '1.1.0');
      const text = doc(`${npmEntry({ integrity: JSON.stringify(d.integrity) })}\n${npmEntry({ key: `${S}n`, ident: `${S}n@1.0.0`, integrity: '""' })}\n${npmEntry({ key: `${S}p`, ident: `${S}p@1.0.0` })}`);
      const files = {
        'bun.lock': text,
        'package.json': JSON.stringify({ name: 'root', patchedDependencies: { [`${S}p@1.0.0`]: 'patches/p.patch' } }),
        'patches/p.patch': 'diff',
        'bunfig.toml': '[install]\nregistry = "https://elsewhere.invalid/"\n',
      };
      const m = memReader(files);
      const client = createRegistryClient(loadRegistryConfig({ files: { npmrc: [`registry=${r.url}`] }, env: {} }), { retries: 0 });
      const report = await runCheck({ head: m.read, headExists: m.exists, client });
      const by = (n: string) => report.findings.filter((f) => f.name === `${S}${n}`).map((f) => [f.kind, f.detail]);
      expect(by('a')).toEqual([]);
      expect(by('n')).toEqual([['UNVERIFIABLE', expect.stringMatching(/tarball dependency: not pinned; bun fetches it from "https:\/\/elsewhere\.invalid\/"/)]]);
      expect(by('p')).toEqual([['UNVERIFIABLE', expect.stringMatching(/file dependency: not pinned; .*patches\/p\.patch/)]]);
      // with the registry both use, the SRI-less entry stays a registry entry (analysed, here script-free)
      const same = memReader({ ...files, 'bunfig.toml': `[install]\nregistry = "${r.url}"\n` });
      const r2 = await runCheck({ head: same.read, headExists: same.exists, client });
      expect(r2.findings.filter((f) => f.name === `${S}n`)).toEqual([]);
      expect(r2.findings.filter((f) => f.name === `${S}p`).map((f) => f.kind)).toEqual(['UNVERIFIABLE']);
    } finally {
      await r.close();
    }
  });
});
