import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeNames, resolveEffectiveRegistries, runCheck, runInit, type CheckOptions } from '../../src/core/engine.js';
import { UsageError, type ResolvedPackage } from '../../src/core/model.js';
import { addPin, emptyPins, parsePins, serializePins } from '../../src/core/pins.js';
import { BinaryLockfileError, registerAdapter, registeredAdapters, unregisterAdapter } from '../../src/lockfiles/detect.js';
import { npmAdapter } from '../../src/lockfiles/npm.js';
import { yarnClassicAdapter } from '../../src/lockfiles/yarn-classic.js';
import type { LockfileAdapter } from '../../src/lockfiles/types.js';
import { createRegistryClient, type RegistryClient } from '../../src/registry/client.js';
import { loadRegistryConfig } from '../../src/registry/config.js';
import { gitReader } from '../../src/util/git.js';
import { fsExists, fsReader } from '../../src/util/fsread.js';
import { VERSION } from '../../src/version.js';
import { startFakeRegistry, type FakePkg, type FakeRegistry } from '../fake-registry/server.js';
import { readScenarioFixtures } from '../fixtures/regen.js';
import { memReader, npmProject, pinFileFor, pointAtRegistry, type Files } from '../helpers/npm-project.js';
import { SCENARIOS, type Dep, type ScenarioName } from '../scenarios.js';

const open: FakeRegistry[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((r) => r.close()));
});

async function start(pkgs: FakePkg[]): Promise<FakeRegistry> {
  const r = await startFakeRegistry(pkgs);
  open.push(r);
  return r;
}

function client(r: FakeRegistry): RegistryClient {
  return createRegistryClient(loadRegistryConfig({ files: { npmrc: [`registry=${r.url}`] }, env: {} }), {
    retries: 0,
    sleep: async () => {},
  });
}

const NAMES = Object.keys(SCENARIOS) as ScenarioName[];
const S = '@kitty-fixture/';
const project = (f: Files): { read: CheckOptions['head']; exists: CheckOptions['headExists'] } => memReader(f);
const tarballs = (r: FakeRegistry): string[] => r.requests.map((q) => q.path).filter((p) => p.startsWith('/-/'));
const brief = (fs: { kind: string; name: string; version?: string }[]): unknown[] =>
  fs.map(({ kind, name, version }) => ({ kind, name, version }));

/** Committed scenario fixtures, pointed at a live fake registry. */
async function scenario(name: ScenarioName) {
  const r = await start(SCENARIOS[name].registry);
  const side = async (s: 'base' | 'head'): Promise<Files> => {
    const f = await readScenarioFixtures(name, s);
    f['package-lock.json'] = pointAtRegistry(f['package-lock.json']!, r);
    return f;
  };
  const base = project(await side('base'));
  const head = project(await side('head'));
  const opts: CheckOptions = { head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) };
  return { r, opts, base, head };
}

describe('runCheck: scenarios', () => {
  it.each(NAMES)('%s → expected findings exactly', async (name) => {
    const { opts } = await scenario(name);
    const report = await runCheck(opts);
    expect(brief(report.findings)).toEqual(SCENARIOS[name].expected);
  });

  it('Review Focus 1: only the version that changed is flagged, with its lockfile path and line', async () => {
    const { opts, head } = await scenario('multiple-versions');
    const lock = (await head.read('package-lock.json'))!;
    const line = lock.split('\n').findIndex((l) => l.includes('"packages/b/node_modules/@kitty-fixture/multi"')) + 1;
    const [f, ...rest] = (await runCheck(opts)).findings;
    expect(rest).toEqual([]);
    expect(f).toMatchObject({
      kind: 'CHANGED_APPROVED',
      name: `${S}multi`,
      version: '2.0.1',
      fromVersion: '1.0.0',
      lockfile: 'package-lock.json',
      line,
    });
  });

  it('builds the report envelope and summary', async () => {
    const { opts } = await scenario('workspaces');
    const report = await runCheck(opts);
    expect(report.schemaVersion).toBe(1);
    expect(report.tool).toEqual({ name: 'scriptkitty', version: VERSION });
    expect(report.lockfiles).toEqual([{ path: 'package-lock.json', pm: 'npm' }]);
    // ws-dep and ws-native; workspace members and their links are the project itself.
    expect(report.summary).toEqual({ deps: 2, scripted: 1, changed: 0, new: 1, unverifiable: 0, pending: 0, incomplete: 0 });
  });

  it('Shai-Hulud detail names the changed digest against the pin', async () => {
    const { opts } = await scenario('approved-launched-file-changed');
    const [f] = (await runCheck(opts)).findings;
    expect(f!.detail).toMatch(/^digest [0-9a-f]{12} not in approved set \(1 approved\)$/);
    expect(f!.fromVersion).toBe('1.0.0');
  });

  it('R31 detail: unapproved install code changed since base', async () => {
    const { opts } = await scenario('unapproved-script-changed');
    const [f] = (await runCheck(opts)).findings;
    expect(f!.detail).toBe('install code changed since base (not approved)');
  });

  it('without a base, unapproved scripted packages are PENDING', async () => {
    const { opts } = await scenario('unapproved-script-changed');
    const { base: _b, baseExists: _e, ...headOnly } = opts;
    const report = await runCheck(headOnly);
    expect(brief(report.findings)).toEqual([{ kind: 'PENDING', name: `${S}drifted`, version: '1.0.1' }]);
    expect(report.summary.pending).toBe(1);
  });

  it('a base without the lockfile → everything scripted is new', async () => {
    const { opts } = await scenario('unapproved-script-changed');
    const empty = project({});
    const report = await runCheck({ ...opts, base: empty.read, baseExists: empty.exists });
    expect(report.findings).toMatchObject([{ kind: 'NEW_SCRIPTED', name: `${S}drifted`, detail: 'new install scripts, not approved' }]);
  });

  it('fetches base tarballs only for unpinned scripted names', async () => {
    const pinned = await scenario('bump-no-change');
    await runCheck(pinned.opts);
    // head no-change@1.0.1 is fingerprinted; base no-change is pinned → not needed. I3 (R104): plain@1.0.1 is an
    // entry the PR changed (a version bump), so its tarball is read too, whatever its lockfile hint says; it used
    // to be skipped as script-free. Its base entry is not needed: head plain has no scripts.
    expect(tarballs(pinned.r).sort()).toEqual(['/-/no-change-1.0.1.tgz', '/-/plain-1.0.1.tgz']);

    const drift = await scenario('unapproved-script-changed');
    await runCheck(drift.opts);
    expect(tarballs(drift.r).sort()).toEqual(['/-/drifted-1.0.0.tgz', '/-/drifted-1.0.1.tgz']);
  });

  it('deep downloads registry tarballs the lockfile says are script-free', async () => {
    const { opts, r } = await scenario('bump-no-change');
    const report = await runCheck({ ...opts, deep: true });
    expect(report.findings).toEqual([]);
    expect(tarballs(r).sort()).toEqual(['/-/no-change-1.0.1.tgz', '/-/plain-1.0.1.tgz']);
  });

  it('lockfile option selects a detected lockfile; an undetected one is a usage error', async () => {
    const { opts } = await scenario('bump-adds-postinstall');
    expect((await runCheck({ ...opts, lockfile: 'package-lock.json' })).findings).toHaveLength(1);
    await expect(runCheck({ ...opts, lockfile: 'pnpm-lock.yaml' })).rejects.toThrow(UsageError);
    await expect(runCheck({ ...opts, lockfile: 'pnpm-lock.yaml' })).rejects.toThrow('"pnpm-lock.yaml"');
  });

  it('INCOMPLETE analysis is counted', async () => {
    const pkgs: FakePkg[] = [{ name: `${S}broken`, version: '1.0.0', scripts: { postinstall: 'node x.js' }, files: { 'x.js': '' }, corruptTarball: true }];
    const r = await start(pkgs);
    const head = project(npmProject({ registry: pkgs, deps: [{ name: `${S}broken`, version: '1.0.0' }], dist: (n, v) => r.dist(n, v) }));
    const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'INCOMPLETE', name: `${S}broken`, version: '1.0.0' }]);
    expect(report.summary).toMatchObject({ deps: 1, scripted: 1, incomplete: 1 });
  });
});

describe('runCheck: approved only by the package manager', () => {
  async function pmApproved(name: ScenarioName, pkg: string) {
    const s = SCENARIOS[name];
    const r = await start(s.registry);
    const mk = (deps: Dep[]) => project(npmProject({ registry: s.registry, deps, allowScripts: [pkg], dist: (n, v) => r.dist(n, v) }));
    const base = mk(s.base);
    const head = mk(s.head);
    return { r, report: await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) }) };
  }

  it('same digest as base → PM_APPROVED_UNPINNED', async () => {
    const { report } = await pmApproved('bump-no-change', `${S}no-change`);
    expect(report.findings).toMatchObject([{ kind: 'PM_APPROVED_UNPINNED', name: `${S}no-change`, version: '1.0.1' }]);
  });

  it('digest differs from base → CHANGED_APPROVED', async () => {
    const { report } = await pmApproved('approved-launched-file-changed', `${S}shai-hulud`);
    expect(report.findings).toMatchObject([
      { kind: 'CHANGED_APPROVED', name: `${S}shai-hulud`, version: '1.0.1', fromVersion: '1.0.0' },
    ]);
    expect(report.findings[0]!.detail).toMatch(/differs from base/);
    expect(report.summary.changed).toBe(1);
  });

  it('base had no install scripts → CHANGED_APPROVED; the approved base entry is checked deep', async () => {
    const { report, r } = await pmApproved('bump-adds-postinstall', `${S}adds-script`);
    expect(report.findings).toMatchObject([{ kind: 'CHANGED_APPROVED', name: `${S}adds-script`, version: '1.1.0' }]);
    expect(report.findings[0]!.detail).toMatch(/base had no install scripts/);
    expect(tarballs(r).sort()).toEqual(['/-/adds-script-1.0.0.tgz', '/-/adds-script-1.1.0.tgz']);
  });

  it('same package on both sides, base lockfile says script-free → PM_APPROVED_UNPINNED, not CHANGED', async () => {
    const reg: FakePkg[] = [{ name: `${S}same`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } }];
    const r = await start(reg);
    const mk = (): Files => npmProject({ registry: reg, deps: [{ name: `${S}same`, version: '1.0.0' }], allowScripts: [`${S}same`], dist: (n, v) => r.dist(n, v) });
    const b = mk();
    b['package-lock.json'] = b['package-lock.json']!.replace('"hasInstallScript": true', '"hasInstallScript": false');
    const base = project(b);
    const head = project(mk());
    const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'PM_APPROVED_UNPINNED', name: `${S}same`, version: '1.0.0' }]);
  });
});

/**
 * Run `fn` with a test-only adapter for `pnpm-lock.yaml` whose content is a JSON ResolvedPackage[];
 * any real adapter for that filename is set aside and restored afterwards.
 */
async function withFakePnpm<T>(fn: () => Promise<T>): Promise<T> {
  const fake: LockfileAdapter = {
    pm: 'pnpm',
    filenames: ['pnpm-lock.yaml'],
    parse: (content, path) => (JSON.parse(content) as ResolvedPackage[]).map((p) => ({ ...p, lockfile: path })),
  };
  const displaced = registeredAdapters().filter((a) => a.filenames.includes('pnpm-lock.yaml'));
  displaced.forEach(unregisterAdapter);
  registerAdapter(fake);
  try {
    return await fn();
  } finally {
    unregisterAdapter(fake);
    displaced.forEach((a) => registerAdapter(a));
  }
}

describe('runCheck: several lockfiles', () => {
  it('analyses every detected lockfile and keeps each package attributed to its own', () => withFakePnpm(async () => {
    const extra: ResolvedPackage = { name: `${S}from-pnpm`, version: '1.0.0', source: 'tarball', resolved: 'https://example.invalid/x.tgz', hasInstallScript: 'unknown', lockfile: 'pnpm-lock.yaml' };
    const { opts } = await scenario('bump-adds-postinstall');
    const files: Files = { 'package.json': (await opts.head('package.json'))!, 'package-lock.json': (await opts.head('package-lock.json'))!, 'pnpm-lock.yaml': JSON.stringify([extra]) };
    const head = project(files);
    const report = await runCheck({ ...opts, head: head.read, headExists: head.exists });
    expect(report.lockfiles).toEqual([
      { path: 'package-lock.json', pm: 'npm' },
      { path: 'pnpm-lock.yaml', pm: 'pnpm' },
    ]);
    expect(report.findings.map((f) => [f.kind, f.name, f.lockfile])).toEqual([
      ['NEW_SCRIPTED', `${S}adds-script`, 'package-lock.json'],
      ['UNVERIFIABLE', `${S}from-pnpm`, 'pnpm-lock.yaml'],
    ]);
    const only = await runCheck({ ...opts, head: head.read, headExists: head.exists, lockfile: 'pnpm-lock.yaml' });
    expect(only.lockfiles).toEqual([{ path: 'pnpm-lock.yaml', pm: 'pnpm' }]);
    expect(only.findings.map((f) => f.name)).toEqual([`${S}from-pnpm`]);
  }));

  // R39: base lockfiles are detected on the base itself; a PM switch does not make everything new.
  async function drift() {
    const { opts, r } = await scenario('unapproved-script-changed');
    const asFake = async (read: CheckOptions['head']): Promise<Files> => {
      const pkgs = npmAdapter.parse((await read('package-lock.json'))!, 'pnpm-lock.yaml');
      return { 'package.json': (await read('package.json'))!, 'pnpm-lock.yaml': JSON.stringify(pkgs) };
    };
    return { opts, r, asFake };
  }

  it('base on another lockfile format (fake pnpm) → head npm still compares against it', () => withFakePnpm(async () => {
    const { opts, asFake } = await drift();
    const base = project(await asFake(opts.base!));
    const report = await runCheck({ ...opts, base: base.read, baseExists: base.exists });
    expect(report.findings).toMatchObject([{ kind: 'NEW_SCRIPTED', name: `${S}drifted`, detail: 'install code changed since base (not approved)' }]);
    expect(report.lockfiles).toEqual([{ path: 'package-lock.json', pm: 'npm' }]);
  }));

  it('npm base → head with only a (fake) pnpm lockfile: base packages are still found', () => withFakePnpm(async () => {
    const { opts, asFake } = await drift();
    const head = project(await asFake(opts.head));
    const report = await runCheck({ ...opts, head: head.read, headExists: head.exists });
    expect(report.findings).toMatchObject([{ kind: 'NEW_SCRIPTED', name: `${S}drifted`, version: '1.0.1', lockfile: 'pnpm-lock.yaml', detail: 'install code changed since base (not approved)' }]);
    // same install code as base → PENDING, not a flood of NEW_SCRIPTED
    const same = project(await asFake(opts.base!));
    const quiet = await runCheck({ ...opts, head: same.read, headExists: same.exists });
    expect(brief(quiet.findings)).toEqual([{ kind: 'PENDING', name: `${S}drifted`, version: '1.0.0' }]);
  }));

  it('base with only bun.lockb (the migration our error asks for) → checked against an empty base', async () => {
    const { opts } = await drift();
    const binary = project({ 'package.json': (await opts.base!('package.json'))!, 'bun.lockb': 'binary' });
    const report = await runCheck({ ...opts, base: binary.read, baseExists: binary.exists });
    expect(report.findings).toMatchObject([{ kind: 'NEW_SCRIPTED', name: `${S}drifted`, detail: 'new install scripts, not approved' }]);
  });

  it('base with bun.lockb beside another lockfile → the readable one is still used', async () => {
    const { opts } = await drift();
    const both = project({ 'package.json': (await opts.base!('package.json'))!, 'package-lock.json': (await opts.base!('package-lock.json'))!, 'bun.lockb': 'binary' });
    const report = await runCheck({ ...opts, base: both.read, baseExists: both.exists });
    expect(report.findings).toMatchObject([{ kind: 'NEW_SCRIPTED', name: `${S}drifted`, detail: 'install code changed since base (not approved)' }]);
  });

  it('head with only bun.lockb is still a loud error', async () => {
    const { opts } = await drift();
    const binary = project({ 'package.json': '{}', 'bun.lockb': 'binary' });
    await expect(runCheck({ ...opts, head: binary.read, headExists: binary.exists })).rejects.toThrow(BinaryLockfileError);
  });

  it('a base lockfile that fails to parse is a loud error naming the base', async () => {
    const { opts } = await drift();
    const bad = project({ 'package-lock.json': '{' });
    await expect(runCheck({ ...opts, base: bad.read, baseExists: bad.exists })).rejects.toThrow(/^base ref: /);
  });
});

describe('runCheck: pinned or approved names are always fingerprinted (R37)', () => {
  const reg: FakePkg[] = [
    { name: `${S}p`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } },
    { name: `${S}p`, version: '1.1.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'CHANGED' } },
  ];
  /** Head lockfile claims p@1.1.0 has no install script. */
  async function lying(o: { pin?: boolean; allow?: boolean; extraPin?: string }) {
    const r = await start(reg);
    const c = client(r);
    const dist = (n: string, v: string) => r.dist(n, v);
    const allowScripts = o.allow === true ? [`${S}p`] : undefined;
    const b = npmProject({ registry: reg, deps: [{ name: `${S}p`, version: '1.0.0' }], dist, ...(allowScripts ? { allowScripts } : {}) });
    let pins = o.pin === true ? parsePins(await pinFileFor(b, [`${S}p@1.0.0`], c)) : emptyPins();
    if (o.extraPin !== undefined) {
      pins = addPin(pins, { pkg: { name: o.extraPin, version: '1.0.0', source: 'git', commit: '1'.repeat(40), hasInstallScript: false, lockfile: 'package-lock.json' }, scripted: 'unknown' }, new Date('2026-12-21T00:00:00.000Z'));
    }
    const pinFile = serializePins(pins);
    const h = npmProject({ registry: reg, deps: [{ name: `${S}p`, version: '1.1.0' }], pinFile, dist, ...(allowScripts ? { allowScripts } : {}) });
    h['package-lock.json'] = h['package-lock.json']!.replace('"hasInstallScript": true', '"hasInstallScript": false');
    const base = project({ ...b, 'scriptkitty.lock.json': pinFile });
    const head = project(h);
    return runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: c });
  }

  it('pinned name, head lockfile says script-free → CHANGED_APPROVED without --deep, no false STALE_PIN', async () => {
    const report = await lying({ pin: true, extraPin: `${S}gone` });
    expect(brief(report.findings)).toEqual([
      { kind: 'CHANGED_APPROVED', name: `${S}p`, version: '1.1.0' },
      { kind: 'STALE_PIN', name: `${S}gone`, version: undefined },
    ]);
  });

  it('PM-approved name, head lockfile says script-free → CHANGED_APPROVED without --deep', async () => {
    const report = await lying({ allow: true });
    expect(brief(report.findings)).toEqual([{ kind: 'CHANGED_APPROVED', name: `${S}p`, version: '1.1.0' }]);
  });
});

describe('I3: under --base, every registry entry the PR changed is analysed with deep semantics', () => {
  const GYP = `${S}gyp-hidden`;
  const OLD = `${S}old-dep`;
  const reg: FakePkg[] = [
    // no scripts map and no gypfile flag: only the tarball's binding.gyp says npm runs node-gyp
    { name: GYP, version: '1.0.0', files: { 'binding.gyp': '{"targets":[{"target_name":"x","sources":["<!(touch pwned)"]}]}', 'index.js': '' } },
    { name: OLD, version: '1.0.0', files: { 'index.js': '' } },
  ];
  async function setup() {
    const r = await start(reg);
    const dist = (n: string, v: string) => r.dist(n, v);
    const base = project(npmProject({ registry: reg, deps: [{ name: OLD, version: '1.0.0' }], dist }));
    const h = npmProject({ registry: reg, deps: [{ name: OLD, version: '1.0.0' }, { name: GYP, version: '1.0.0' }], dist });
    // the lockfile entry omits hasInstallScript (npm reads that as false)
    expect(h['package-lock.json']).not.toContain('hasInstallScript');
    const head = project(h);
    return { r, base, head };
  }

  it('a new dependency whose entry omits hasInstallScript while its tarball ships binding.gyp is flagged', async () => {
    const { r, base, head } = await setup();
    const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'NEW_SCRIPTED', name: GYP, version: '1.0.0' }]);
    // the entry identical to the base's is not downloaded: the cost follows the PR's lockfile diff
    expect(tarballs(r)).toEqual(['/-/gyp-hidden-1.0.0.tgz']);
  });

  it('without a base the lockfile hint is still trusted (documented; --deep closes it)', async () => {
    const { r, head } = await setup();
    const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    expect(report.findings).toEqual([]);
    const deep = await runCheck({ head: head.read, headExists: head.exists, client: client(r), deep: true });
    expect(brief(deep.findings)).toEqual([{ kind: 'PENDING', name: GYP, version: '1.0.0' }]);
  });

  it('an existing entry whose integrity, URL or version the PR changes is analysed deep too', async () => {
    const { r, base } = await setup();
    const dist = (n: string, v: string) => r.dist(n, v);
    // the PR keeps the name and version but points the entry at the binding.gyp tarball
    const h = npmProject({ registry: reg, deps: [{ name: OLD, version: '1.0.0' }], dist });
    const g = r.dist(GYP, '1.0.0');
    const o = r.dist(OLD, '1.0.0');
    h['package-lock.json'] = h['package-lock.json']!.replace(o.tarball, g.tarball).replace(o.integrity, g.integrity);
    const head = project(h);
    const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'NEW_SCRIPTED', name: OLD, version: '1.0.0' }]);
  });
});

describe('runCheck: yarn classic local shadows (R51)', () => {
  const reg: FakePkg[] = [{ name: `${S}sh`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } }];
  const ROOT_PKG = '{"name":"@kitty-fixture/root","version":"0.0.0","private":true}';
  /** A yarn.lock whose only entry is `@kitty-fixture/sh@<range>` with a genuine registry resolved + integrity. */
  function yarnLock(r: FakeRegistry, range: string): string {
    const d = r.dist(`${S}sh`, '1.0.0');
    return `# yarn lockfile v1\n\n\n${JSON.stringify(`${S}sh@${range}`)}:\n  version "1.0.0"\n  resolved "${r.url}${S}sh/-/sh-1.0.0.tgz"\n  integrity ${d.integrity}\n`;
  }
  const evil = { 'package.json': '{"name":"@kitty-fixture/sh","version":"1.0.0","scripts":{"postinstall":"node pwn.js"}}', 'pwn.js': 'x' };
  const dirFiles = (dir: string): Files => Object.fromEntries(Object.entries(evil).map(([k, v]) => [`${dir}/${k}`, v]));

  it('head: a committed <range>/package.json turns the registry entry into an UNVERIFIABLE file entry naming the directory', async () => {
    const r = await start(reg);
    const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, 'latest'), ...dirFiles('latest') });
    const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'UNVERIFIABLE', name: `${S}sh`, version: '1.0.0' }]);
    expect(report.findings[0]!.detail).toBe('file dependency: not pinned; local directory "latest" shadows the lockfile entry');
    expect(r.requests).toEqual([]);
  });

  it('head: without that directory the entry stays a registry entry and is fingerprinted', async () => {
    const r = await start(reg);
    const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, 'latest') });
    const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'PENDING', name: `${S}sh`, version: '1.0.0' }]);
    expect(r.requests.map((q) => q.path)).toContain(`/${S}sh/-/sh-1.0.0.tgz`);
  });

  it('head: "." shadows with the project root; ".." and backslash paths are file entries without a lookup', async () => {
    for (const [range, files] of [['.', {}], ['..', {}], ['a\\b', {}], ['x/../latest', dirFiles('latest')]] as [string, Files][]) {
      const r = await start(reg);
      const reads: string[] = [];
      const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, range), ...files });
      const read: CheckOptions['head'] = Object.assign(async (rel: string) => head.read(rel), {
        list: async (dir: string) => {
          reads.push(dir);
          return head.read.list!(dir);
        },
      });
      const report = await runCheck({ head: read, headExists: head.exists, client: client(r) });
      expect(report.findings.map((f) => [f.kind, f.detail]), range).toEqual([
        ['UNVERIFIABLE', `file dependency: not pinned; local directory ${JSON.stringify(range)} shadows the lockfile entry`],
      ]);
      if (range === '..' || range.includes('\\')) expect(reads).toEqual([]);
    }
  });

  it('head: a listing the reader refuses (e.g. a symlink out of the root), or a reader without listing, counts as shadowed', async () => {
    const r = await start(reg);
    const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, 'latest'), 'latest/x.txt': 'x' });
    const refusing: CheckOptions['head'] = Object.assign(async (rel: string) => head.read(rel), {
      list: async (dir: string) => {
        if (dir === 'latest') throw new UsageError('path "latest" resolves outside the project root');
        return head.read.list!(dir);
      },
    });
    const unlisted: CheckOptions['head'] = async (rel) => head.read(rel);
    for (const read of [refusing, unlisted]) {
      const report = await runCheck({ head: read, headExists: head.exists, client: client(r) });
      expect(brief(report.findings)).toEqual([{ kind: 'UNVERIFIABLE', name: `${S}sh`, version: '1.0.0' }]);
    }
  });

  it('base: the shadow is looked up in the base tree, so a base entry shadowed there is not a registry baseline', async () => {
    const r = await start(reg);
    const lock = yarnLock(r, 'latest');
    const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': lock });
    const plainBase = project({ 'package.json': ROOT_PKG, 'yarn.lock': lock });
    const same = await runCheck({ head: head.read, headExists: head.exists, base: plainBase.read, baseExists: plainBase.exists, client: client(r) });
    expect(brief(same.findings)).toEqual([{ kind: 'PENDING', name: `${S}sh`, version: '1.0.0' }]);

    const shadowedBase = project({ 'package.json': ROOT_PKG, 'yarn.lock': lock, ...dirFiles('latest') });
    const report = await runCheck({ head: head.read, headExists: head.exists, base: shadowedBase.read, baseExists: shadowedBase.exists, client: client(r) });
    // the base entry is a file entry there, so the head digest has no registry baseline
    expect(report.findings).toMatchObject([{ kind: 'NEW_SCRIPTED', name: `${S}sh`, version: '1.0.0', detail: expect.stringMatching(/^new install scripts, not approved/) }]);
  });

  it('base: a head-only directory does not shadow the base entry, and vice versa the head entry is shadowed', async () => {
    const r = await start(reg);
    const lock = yarnLock(r, 'latest');
    const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': lock, ...dirFiles('latest') });
    const base = project({ 'package.json': ROOT_PKG, 'yarn.lock': lock });
    const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) });
    expect(report.findings).toMatchObject([{ kind: 'UNVERIFIABLE', name: `${S}sh`, detail: expect.stringContaining('local directory "latest"') }]);
  });
});

describe('runCheck: yarn classic local shadows are found as macOS and Windows find them (R52)', () => {
  const reg: FakePkg[] = [{ name: `${S}sh`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } }];
  const ROOT_PKG = '{"name":"@kitty-fixture/root","version":"0.0.0","private":true}';
  const EVIL = '{"name":"@kitty-fixture/sh","version":"1.0.0","scripts":{"postinstall":"node pwn.js"}}';
  function yarnLock(r: FakeRegistry, range: string): string {
    const d = r.dist(`${S}sh`, '1.0.0');
    return `# yarn lockfile v1\n\n\n${JSON.stringify(`${S}sh@${range}`)}:\n  version "1.0.0"\n  resolved "${r.url}${S}sh/-/sh-1.0.0.tgz"\n  integrity ${d.integrity}\n`;
  }
  const NFD = 'cafe\u0301';
  const NFC = 'caf\u00e9';
  // [range, tree path of the shadowing package.json]
  const SHADOWED: [string, string][] = [
    ['latest', 'Latest/package.json'],
    ['latest', 'LATEST/Package.JSON'],
    ['latest.', 'latest/package.json'],
    ['latest ', 'latest/package.json'],
    ['latest', 'latest. /package.json'],
    [NFC, `${NFD}/package.json`],
    [NFD, `${NFC}/package.json`],
    ['a/b/c', 'A/b/C./package.json'],
    ['x/../Latest', 'latest/package.json'],
  ];

  for (const [range, file] of SHADOWED) {
    it(`head: ${JSON.stringify(range)} is shadowed by ${JSON.stringify(file)}`, async () => {
      const r = await start(reg);
      const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, range), [file]: EVIL });
      const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
      expect(report.findings.map((f) => [f.kind, f.name, f.detail])).toEqual([
        ['UNVERIFIABLE', `${S}sh`, `file dependency: not pinned; local directory ${JSON.stringify(range)} shadows the lockfile entry`],
      ]);
      expect(r.requests).toEqual([]);
    });
  }

  it('head: a fold-equal directory without a package.json, or a fold-different name, does not shadow', async () => {
    for (const file of ['Latest/other.json', 'latestx/package.json', 'lat/est/package.json']) {
      const r = await start(reg);
      const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, 'latest'), [file]: EVIL });
      const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
      expect(brief(report.findings), file).toEqual([{ kind: 'PENDING', name: `${S}sh`, version: '1.0.0' }]);
    }
  });

  it('base: the fold-aware lookup runs on the base tree', async () => {
    const r = await start(reg);
    const lock = yarnLock(r, 'latest');
    const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': lock });
    for (const file of ['Latest/package.json', 'latest./PACKAGE.json', `LATEST /package.json`]) {
      const base = project({ 'package.json': ROOT_PKG, 'yarn.lock': lock, [file]: EVIL });
      const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) });
      expect(report.findings, file).toMatchObject([{ kind: 'NEW_SCRIPTED', name: `${S}sh`, detail: expect.stringMatching(/^new install scripts, not approved/) }]);
    }
  });

  // B2: NTFS and APFS compare by upper-casing (ı and ſ upper-case to I and S), and ignore default-ignorable code points
  const FOLDED: [string, string][] = [
    ['kitty', 'k\u0131tty/package.json'],
    ['k\u0131tty', 'KITTY/package.json'],
    ['latest', 'late\u017ft/package.json'],
    ['late\u017ft', 'LATEST/package.json'],
    ['latest', 'lat\u200best/package.json'],
    ['la\u00adtest', 'latest/package.json'],
    // M1: a default-ignorable between a base and its combining mark must not block NFC composition
    ['cafe\u200d\u0301', 'caf\u00e9/package.json'],
    ['caf\u00e9', 'cafe\u034f\u0301/package.json'],
  ];
  for (const [range, file] of FOLDED) {
    it(`B2: head: ${JSON.stringify(range)} is shadowed by ${JSON.stringify(file)}`, async () => {
      const r = await start(reg);
      const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, range), [file]: EVIL });
      const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
      expect(brief(report.findings)).toEqual([{ kind: 'UNVERIFIABLE', name: `${S}sh`, version: '1.0.0' }]);
    });
  }

  it('B3: a Windows 8.3 short name (`~<digit>`) in a shadow dir counts as shadowed without a lookup, whatever the tree holds', async () => {
    for (const range of ['KITTY-~1', 'kitty~2', 'a/LONGNA~1/b']) {
      const r = await start(reg);
      const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, range), 'kitty-fixture-long-name/package.json': EVIL });
      const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
      expect(report.findings.map((f) => [f.kind, f.detail]), range).toEqual([
        ['UNVERIFIABLE', `file dependency: not pinned; local directory ${JSON.stringify(range)} shadows the lockfile entry`],
      ]);
    }
  });

  it('B1/B3: a huge ". . . x" range is shadowed (over 4096 chars) and checked in linear time', async () => {
    const r = await start(reg);
    const range = '. '.repeat(60_000) + 'x';
    const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, range) });
    const t = performance.now();
    const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    // R110: local max 39 ms (Node) / 24 ms (Bun); ceiling 500 ms = 12x. A quadratic fold of 120k chars is ~1.4e10 steps, 7 s+.
    expect(performance.now() - t).toBeLessThan(500);
    expect(brief(report.findings)).toEqual([{ kind: 'UNVERIFIABLE', name: `${S}sh`, version: '1.0.0' }]);
  }, 30_000);

  it('B1: a huge ". . . x" entry name in a listing is folded in linear time', async () => {
    const r = await start(reg);
    const huge = '. '.repeat(60_000) + 'x';
    const head = project({ 'package.json': ROOT_PKG, 'yarn.lock': yarnLock(r, 'latest'), [`${huge}/f`]: 'x' });
    const t = performance.now();
    const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    // R110: local max 4.4 ms (Node) / 24 ms (Bun); ceiling 250 ms = 10x. A quadratic fold of 120k chars is ~1.4e10 steps, 7 s+.
    expect(performance.now() - t).toBeLessThan(250);
    expect(brief(report.findings)).toEqual([{ kind: 'PENDING', name: `${S}sh`, version: '1.0.0' }]);
  }, 30_000);

  it('m1: k shadow candidates against an n-entry listing fold each entry once, not k·n times', async () => {
    const r = await start(reg);
    const n = 8000; // R110: doubled from 4000 so that k·n folds (6.4e7, ~1 µs each, ~60 s) exceed the 5 s ceiling by 10x+
    const one = yarnLock(r, 'tag0');
    const block = one.slice(one.indexOf('"'));
    let lock = one.slice(0, one.indexOf('"'));
    const files: Files = { 'package.json': ROOT_PKG };
    for (let i = 0; i < n; i++) {
      lock += (i === 0 ? '' : '\n') + block.replace('@tag0', `@tag${i}`);
      files[`D${'x'.repeat(40)}${i}/f`] = 'x';
    }
    files['yarn.lock'] = lock;
    const head = project(files);
    const t = performance.now();
    const report = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    // R110: local max (n=4000) 234 ms Node / 145 ms Bun, so ~470 ms at n=8000; ceiling 5000 ms = 10x.
    expect(performance.now() - t).toBeLessThan(5000);
    expect(new Set(report.findings.map((f) => f.kind))).toEqual(new Set(['PENDING']));
  }, 120_000);

  it('real readers: head on disk (fsReader) and base at a git ref (gitReader) find `Latest/` for range "latest"', async () => {
    const r = await start(reg);
    const dir = mkdtempSync(join(tmpdir(), 'kitty-r52-'));
    try {
      const put = (rel: string, text: string): void => {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), text);
      };
      const git = (...args: string[]): string =>
        execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      put('package.json', ROOT_PKG);
      put('yarn.lock', yarnLock(r, 'latest'));
      put('Latest/package.json', EVIL);
      git('init', '-q');
      git('config', 'user.name', 'kitty-fixture');
      git('config', 'user.email', 'kitty-fixture@example.invalid');
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      rmSync(join(dir, 'Latest'), { recursive: true });
      const headRep = await runCheck({ head: fsReader(dir), headExists: fsExists(dir), client: client(r) });
      expect(brief(headRep.findings)).toEqual([{ kind: 'PENDING', name: `${S}sh`, version: '1.0.0' }]);
      const g = gitReader(dir, 'HEAD');
      const report = await runCheck({ head: fsReader(dir), headExists: fsExists(dir), base: g.read, baseExists: g.exists, client: client(r) });
      expect(report.findings).toMatchObject([{ kind: 'NEW_SCRIPTED', name: `${S}sh` }]);
      put('Latest/package.json', EVIL);
      const shadowed = await runCheck({ head: fsReader(dir), headExists: fsExists(dir), client: client(r) });
      expect(brief(shadowed.findings)).toEqual([{ kind: 'UNVERIFIABLE', name: `${S}sh`, version: '1.0.0' }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runCheck: only approvals already in the base count (R36)', () => {
  it('an approval the PR removes no longer counts either', async () => {
    const s = SCENARIOS['bump-no-change'];
    const r = await start(s.registry);
    const dist = (n: string, v: string) => r.dist(n, v);
    const base = project(npmProject({ registry: s.registry, deps: s.base, allowScripts: [`${S}no-change`], dist }));
    const head = project(npmProject({ registry: s.registry, deps: s.head, dist }));
    const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'PENDING', name: `${S}no-change`, version: '1.0.1' }]);
  });

  it('I2: a name the base allowlist approves, added by the PR as a new scripted dependency → NEW_SCRIPTED', async () => {
    const s = SCENARIOS['bump-adds-postinstall'];
    const r = await start(s.registry);
    const dist = (n: string, v: string) => r.dist(n, v);
    const name = `${S}adds-script`;
    // the base approves the name ahead of time (or keeps a stale entry) but has no such dependency
    const base = project(npmProject({ registry: s.registry, deps: [], allowScripts: [name], dist }));
    const head = project(npmProject({ registry: s.registry, deps: [{ name, version: '1.1.0' }], allowScripts: [name], dist }));
    const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'NEW_SCRIPTED', name, version: '1.1.0' }]);
    expect(report.findings[0]!.detail).toMatch(/^approved by name; not in base/);
    // without a base nothing changes: info
    const headOnly = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    expect(brief(headOnly.findings)).toEqual([{ kind: 'PM_APPROVED_UNPINNED', name, version: '1.1.0' }]);
  });

  it("I2: another package manager's allowlist does not approve an npm entry (repo with two lockfiles)", () => withFakePnpm(async () => {
    const s = SCENARIOS['bump-no-change'];
    const r = await start(s.registry);
    const dist = (n: string, v: string) => r.dist(n, v);
    const name = `${S}no-change`;
    const side = (deps: Dep[]): Files => {
      const f = npmProject({ registry: s.registry, deps, dist });
      // pnpm (the fake adapter's PM) approves the name; npm's allowScripts does not
      const pj = JSON.parse(f['package.json']!) as Record<string, unknown>;
      pj['pnpm'] = { onlyBuiltDependencies: [name] };
      f['package.json'] = JSON.stringify(pj);
      f['pnpm-lock.yaml'] = '[]';
      return f;
    };
    const base = project(side(s.base));
    const head = project(side(s.head));
    const report = await runCheck({ head: head.read, headExists: head.exists, base: base.read, baseExists: base.exists, client: client(r) });
    expect(brief(report.findings)).toEqual([{ kind: 'PENDING', name, version: '1.0.1' }]);
    const headOnly = await runCheck({ head: head.read, headExists: head.exists, client: client(r) });
    expect(brief(headOnly.findings)).toEqual([{ kind: 'PENDING', name, version: '1.0.1' }]);
    // init does not pin it on the strength of the other package manager's approval
    const init = await runInit({ head: head.read, headExists: head.exists, client: client(r), now: new Date('2026-12-21T00:00:00.000Z') });
    expect(Object.keys(init.pins.registry)).toEqual([]);
    expect(init.pending.map((a) => a.pkg.name)).toEqual([name]);
  }));

  it('without a base, head approvals count', async () => {
    const { opts } = await scenario('self-approved-in-pr');
    const { base: _b, baseExists: _e, ...headOnly } = opts;
    expect(brief((await runCheck(headOnly)).findings)).toEqual([{ kind: 'PM_APPROVED_UNPINNED', name: `${S}self-approved`, version: '1.0.0' }]);
  });
});

describe('runCheck with a git base ref', () => {
  it('reads the base from git and the head from disk', async () => {
    const name = 'approved-launched-file-changed';
    const { r } = await scenario(name);
    const dir = mkdtempSync(join(tmpdir(), 'scriptkitty-engine-'));
    try {
      const put = async (side: 'base' | 'head'): Promise<void> => {
        const f = await readScenarioFixtures(name, side);
        f['package-lock.json'] = pointAtRegistry(f['package-lock.json']!, r);
        for (const [rel, text] of Object.entries(f)) {
          mkdirSync(dirname(join(dir, rel)), { recursive: true });
          writeFileSync(join(dir, rel), text);
        }
      };
      const git = (...a: string[]): string => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
      git('init', '-q');
      git('config', 'user.name', 'kitty-fixture');
      git('config', 'user.email', 'kitty-fixture@example.invalid');
      await put('base');
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      await put('head');
      const base = gitReader(dir, 'HEAD');
      const report = await runCheck({ head: fsReader(dir), headExists: fsExists(dir), base: base.read, baseExists: base.exists, client: client(r) });
      expect(brief(report.findings)).toEqual(SCENARIOS[name].expected);

      const missing = gitReader(dir, 'f'.repeat(40));
      await expect(
        runCheck({ head: fsReader(dir), headExists: fsExists(dir), base: missing.read, baseExists: missing.exists, client: client(r) }),
      ).rejects.toThrow('fetch-depth: 0');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('analyzeNames', () => {
  it('analyses only the named entries, always fingerprinting the tarball (deep), and returns the pins', async () => {
    const { r, head } = await scenario('bump-no-change');
    const lock = (await head.read('package-lock.json'))!.replace('"hasInstallScript": true', '"hasInstallScript": false');
    const files: Files = { 'package-lock.json': lock, 'scriptkitty.lock.json': (await head.read('scriptkitty.lock.json'))! };
    const p = project(files);
    const { analyzed, pins } = await analyzeNames({ head: p.read, headExists: p.exists, client: client(r), names: [`${S}no-change`] });
    expect(analyzed.map((a) => [a.pkg.name, a.pkg.version, a.scripted])).toEqual([[`${S}no-change`, '1.0.1', true]]);
    expect(analyzed[0]!.fp?.digest).toBe(pins.registry[`${S}no-change`]![0]!.digest);
    expect(tarballs(r)).toEqual([expect.stringContaining('no-change')]);
  });
});

describe('runInit', () => {
  const NOW = new Date('2026-12-21T12:00:00.000Z');
  const reg: FakePkg[] = [
    { name: `${S}approved`, version: '1.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a' } },
    { name: `${S}approved`, version: '2.0.0', scripts: { postinstall: 'node a.js' }, files: { 'a.js': 'a2' } },
    { name: `${S}unapproved`, version: '1.0.0', scripts: { install: 'node b.js' }, files: { 'b.js': 'b' } },
    { name: `${S}plain`, version: '1.0.0', files: { 'index.js': '' } },
    { name: `${S}broken`, version: '1.0.0', scripts: { postinstall: 'node c.js' }, files: { 'c.js': 'c' }, corruptTarball: true },
  ];
  const deps: Dep[] = [
    { name: `${S}approved`, version: '1.0.0' },
    { name: `${S}approved`, version: '2.0.0', workspace: 'w' },
    { name: `${S}unapproved`, version: '1.0.0' },
    { name: `${S}plain`, version: '1.0.0' },
    { name: `${S}broken`, version: '1.0.0' },
    { name: `${S}git-ok`, version: '1.0.0', gitCommit: 'c'.repeat(40) },
    { name: `${S}git-branch`, version: '1.0.0', gitCommit: 'd'.repeat(40) },
    { name: `${S}git-unapproved`, version: '1.0.0', gitCommit: 'e'.repeat(40) },
  ];
  const approved = [`${S}approved`, `${S}broken`, `${S}plain`, `${S}git-ok`, `${S}git-branch`];
  const existing = addPin(emptyPins(), { pkg: { name: `${S}kept`, version: '0.1.0', source: 'git', commit: 'f'.repeat(40), hasInstallScript: false, lockfile: 'package-lock.json' }, scripted: 'unknown' }, NOW);

  async function setup(pinFile?: string) {
    const r = await start(reg);
    const f = npmProject({ registry: reg, workspaces: { w: {} }, deps, allowScripts: approved, dist: (n, v) => r.dist(n, v), ...(pinFile !== undefined ? { pinFile } : {}) });
    // git-branch resolves to a mutable branch, which can never be pinned
    f['package-lock.json'] = f['package-lock.json']!.replaceAll(`#${'d'.repeat(40)}`, '#main');
    return { r, head: project(f) };
  }

  it('pins PM-approved scripted packages; lists the rest as pending without aborting', async () => {
    const { r, head } = await setup(serializePins(existing));
    const { pins, pending } = await runInit({ head: head.read, headExists: head.exists, client: client(r), now: NOW });
    expect(Object.keys(pins.registry)).toEqual([`${S}approved`]);
    expect(pins.registry[`${S}approved`]!.map((e) => [e.firstVersion, e.approvedAt])).toEqual([
      ['1.0.0', NOW.toISOString()],
      ['2.0.0', NOW.toISOString()],
    ]);
    expect(pins.sources).toEqual({
      [`${S}git-ok`]: { source: 'git', ref: 'c'.repeat(40) },
      [`${S}kept`]: { source: 'git', ref: 'f'.repeat(40) },
    });
    expect(pending.map((a) => `${a.pkg.name}@${a.pkg.version}`).sort()).toEqual([
      `${S}broken@1.0.0`,
      `${S}git-branch@1.0.0`,
      `${S}git-unapproved@1.0.0`,
      `${S}unapproved@1.0.0`,
    ]);
    expect(pending.find((a) => a.pkg.name === `${S}broken`)!.incomplete).toMatch(/^integrity: /);
  });

  it('is idempotent: a second run over its own pins adds nothing', async () => {
    const first = await setup();
    const once = await runInit({ head: first.head.read, headExists: first.head.exists, client: client(first.r), now: NOW });
    const again = await setup(serializePins(once.pins));
    const twice = await runInit({ head: again.head.read, headExists: again.head.exists, client: client(again.r), now: new Date('2027-01-01T00:00:00.000Z') });
    expect(serializePins(twice.pins)).toBe(serializePins(once.pins));
    expect(twice.pending.length).toBe(once.pending.length);
    // the pins round-trip through the strict parser
    expect(parsePins(serializePins(twice.pins))).toEqual(twice.pins);
  });

  it('R38: never adds a digest for a name the input pin file already pins', async () => {
    const r0 = await start(reg);
    const oldPins = await pinFileFor(npmProject({ registry: reg, deps: [{ name: `${S}approved`, version: '1.0.0' }], dist: (n, v) => r0.dist(n, v) }), [`${S}approved@1.0.0`], client(r0));
    const { r, head } = await setup(oldPins);
    const { pins, pending } = await runInit({ head: head.read, headExists: head.exists, client: client(r), now: NOW });
    expect(serializePins({ ...pins, sources: emptyPins().sources })).toBe(serializePins({ ...parsePins(oldPins), sources: emptyPins().sources }));
    expect(pending.map((a) => `${a.pkg.name}@${a.pkg.version}`)).toContain(`${S}approved@2.0.0`);
    expect(pending.map((a) => `${a.pkg.name}@${a.pkg.version}`)).not.toContain(`${S}approved@1.0.0`);
  });

  it('never replaces an existing source pin for another ref', async () => {
    const old = { name: `${S}git-ok`, version: '0.9.0', source: 'git' as const, commit: '9'.repeat(40), hasInstallScript: false, lockfile: 'package-lock.json' };
    const { r, head } = await setup(serializePins(addPin(emptyPins(), { pkg: old, scripted: 'unknown' }, NOW)));
    const { pins, pending } = await runInit({ head: head.read, headExists: head.exists, client: client(r), now: NOW });
    expect(pins.sources[`${S}git-ok`]).toEqual({ source: 'git', ref: '9'.repeat(40) });
    expect(pending.map((a) => a.pkg.name)).toContain(`${S}git-ok`);
  });
});

describe('R59: a registry entry without an SRI integrity', () => {
  const reg = (over: Partial<ResolvedPackage> & { lockfile: string }): ResolvedPackage => ({
    name: `${S}x`,
    version: '1.0.0',
    source: 'registry',
    hasInstallScript: 'unknown',
    ...over,
  });
  const adapterFor = (pm: LockfileAdapter['pm'], file: string): LockfileAdapter => ({ pm, filenames: [file], parse: () => [] });
  const noNet = (ours: string): RegistryClient => ({
    registryFor: () => ours,
    manifest: () => Promise.reject(new Error('no network')),
    tarball: () => Promise.reject(new Error('no network')),
  });
  const NPMJS = 'https://registry.npmjs.org/';
  const run = (pkg: ResolvedPackage, pm: LockfileAdapter['pm'], files: Files = {}, ours = NPMJS) =>
    resolveEffectiveRegistries([pkg], [{ path: pkg.lockfile, adapter: adapterFor(pm, pkg.lockfile) }], memReader(files).read, noNet(ours), { env: {} });

  it('npm, pnpm and yarn classic: becomes an unverifiable tarball whatever the config says (replace-registry-host, Yarn 1 host rewrites)', async () => {
    const url = `${NPMJS}${S}x/-/x-1.0.0.tgz`;
    for (const [pm, lockfile] of [['npm', 'package-lock.json'], ['pnpm', 'pnpm-lock.yaml'], ['yarn-classic', 'yarn.lock']] as const) {
      for (const resolved of [url, undefined]) {
        const [out] = await run(reg({ lockfile, ...(resolved !== undefined ? { resolved } : {}) }), pm);
        expect(out!.source, `${pm} ${String(resolved)}`).toBe('tarball');
        expect(out!.registryNote, pm).toMatch(/no SRI integrity/);
        if (resolved !== undefined) expect(out!.resolved).toBe(resolved);
      }
    }
  });

  it('an integrity with no supported SRI token is no SRI', async () => {
    for (const integrity of ['', 'abc', 'md5-AAAA', 'sha512-', 'sha512-***']) {
      const [out] = await run(reg({ lockfile: 'package-lock.json', integrity, resolved: `${NPMJS}${S}x/-/x-1.0.0.tgz` }), 'npm');
      expect(out!.source, integrity).toBe('tarball');
    }
  });

  it('with an SRI integrity the bytes are pinned on both sides: unchanged, whatever registry the package manager uses', async () => {
    const integrity = 'sha512-AAAA';
    const evil = { '.npmrc': 'registry=https://evil.invalid/\n' };
    for (const [pm, lockfile] of [['npm', 'package-lock.json'], ['pnpm', 'pnpm-lock.yaml'], ['yarn-classic', 'yarn.lock'], ['bun', 'bun.lock'], ['deno', 'deno.lock']] as const) {
      for (const resolved of [`https://evil.invalid/${S}x/-/x-1.0.0.tgz`, undefined]) {
        const pkg = reg({ lockfile, integrity, ...(resolved !== undefined ? { resolved } : {}) });
        const [out] = await run(pkg, pm, evil);
        // R107: an npm lockfile URL must be on the registry npm is configured with; here the .npmrc names
        // evil.invalid, so it is, and the entry stays a registry entry (its SRI pins the bytes)
        expect(out, `${pm} ${String(resolved)}`).toEqual(pkg);
      }
    }
  });

  it('C1: an integrity with two distinct digests for one algorithm is no SRI, for every package manager', async () => {
    const two = `sha512-${'A'.repeat(86)}== sha512-${'B'.repeat(86)}==`;
    for (const [pm, lockfile] of [['npm', 'package-lock.json'], ['pnpm', 'pnpm-lock.yaml'], ['yarn-classic', 'yarn.lock'], ['yarn-berry', 'yarn.lock'], ['bun', 'bun.lock'], ['deno', 'deno.lock']] as const) {
      for (const resolved of [`${NPMJS}${S}x/-/x-1.0.0.tgz`, undefined]) {
        const [out] = await run(reg({ lockfile, integrity: two, ...(resolved !== undefined ? { resolved } : {}) }), pm);
        expect(out!.source, `${pm} ${String(resolved)}`).toBe('tarball');
        expect(out!.registryNote, pm).toMatch(/more than one sha512 digest/);
      }
    }
    // the same digest twice is still one digest
    const one = `sha512-${'A'.repeat(86)}==`;
    const [same] = await run(reg({ lockfile: 'package-lock.json', integrity: `${one} ${one}`, resolved: `${NPMJS}${S}x/-/x-1.0.0.tgz` }), 'npm');
    expect(same!.source).toBe('registry');
  });

  it('R105: an integrity with a token that is not a plain sha512/384/256/1 SRI is no SRI, for every package manager', async () => {
    const one = `sha512-${'A'.repeat(86)}==`;
    for (const integrity of [`sha1-${'A'.repeat(27)}= sha224-${'B'.repeat(38)}==`, `${one} sha512-${'B'.repeat(86)}==?opt`, `${one} SHA512-${'B'.repeat(86)}==`, `${one}?opt`]) {
      for (const [pm, lockfile] of [['npm', 'package-lock.json'], ['pnpm', 'pnpm-lock.yaml'], ['yarn-classic', 'yarn.lock'], ['yarn-berry', 'yarn.lock'], ['bun', 'bun.lock'], ['deno', 'deno.lock']] as const) {
        const [out] = await run(reg({ lockfile, integrity, resolved: `${NPMJS}${S}x/-/x-1.0.0.tgz` }), pm);
        expect(out!.source, `${pm} ${integrity}`).toBe('tarball');
        expect(out!.registryNote, pm).toMatch(/not a plain sha512, sha384, sha256 or sha1 SRI|more than one/);
      }
    }
  });

  it('R106: an SRI without sha512 on an entry whose URL the lockfile does not fix is UNVERIFIABLE, for every PM that resolves it through config', async () => {
    const weak = { sha1: `sha1-${'A'.repeat(27)}=`, sha256: `sha256-${'A'.repeat(43)}=`, sha384: `sha384-${'A'.repeat(64)}` };
    const strong = `sha512-${'A'.repeat(86)}==`;
    // N-R3-2: Yarn 1 is not among them: its adapter refuses a registry entry without `resolved` (below)
    for (const [pm, lockfile] of [['npm', 'package-lock.json'], ['pnpm', 'pnpm-lock.yaml'], ['bun', 'bun.lock'], ['deno', 'deno.lock']] as const) {
      for (const [algo, integrity] of Object.entries(weak)) {
        const [out] = await run(reg({ lockfile, integrity }), pm);
        expect(out!.source, `${pm} ${algo}`).toBe('tarball');
        expect(out!.registryNote, `${pm} ${algo}`).toBe('weak integrity: the package manager may accept a stronger digest from the registry');
        // R107 (I-R3-1): and no source pin holds it, since the pinned integrity is the one the merge defeats
        expect(out!.unpinnable, `${pm} ${algo}`).toMatch(/no sha512 digest and no tarball URL in the lockfile/);
      }
      // a sha512 token anywhere makes it location-independent (pacote throws EINTEGRITY instead of merging)
      for (const integrity of [strong, `${weak.sha1} ${strong}`]) {
        const [out] = await run(reg({ lockfile, integrity }), pm);
        expect(out!.registryNote ?? '', `${pm} ${integrity}`).not.toMatch(/weak integrity/);
        expect(out!.unpinnable, `${pm} ${integrity}`).toBeUndefined();
      }
    }
    // a URL the lockfile fixes keeps the R105 rules: no registry packument is merged into its integrity
    for (const [pm, lockfile] of [['npm', 'package-lock.json'], ['pnpm', 'pnpm-lock.yaml'], ['yarn-classic', 'yarn.lock'], ['bun', 'bun.lock'], ['deno', 'deno.lock']] as const) {
      for (const [algo, integrity] of Object.entries(weak)) {
        const fixed = reg({ lockfile, integrity, resolved: `${NPMJS}${S}x/-/x-1.0.0.tgz` });
        expect((await run(fixed, pm))[0]!.source, `${pm} ${algo} with a URL`).toBe('registry');
      }
    }
    // the Yarn 1 adapter never yields a registry entry without `resolved`, so R106 cannot apply to Yarn 1
    const yarn1 = `# yarn lockfile v1\n\n"${S}x@1.0.0":\n  version "1.0.0"\n  integrity ${weak.sha1}\n`;
    expect(() => yarnClassicAdapter.parse(yarn1, 'yarn.lock')).toThrow(/has no "resolved"/);
  });

  // R107 (P-R3-1): npm fetches a lockfile URL as it is (or, on registry.npmjs.org, rewritten to its registry by the
  // default replace-registry-host); a host npm turns into a git dependency skips the integrity check. So an npm
  // registry entry keeps `registry` only on the effective registry; anything else is an unverifiable tarball.
  it('R107: an npm registry entry whose lockfile URL is not on the effective registry is an UNVERIFIABLE tarball, with a sanitized note', async () => {
    const integrity = `sha512-${'A'.repeat(86)}==`;
    const at = (resolved: string, files: Files = {}, ours = NPMJS, name = `${S}x`) =>
      run(reg({ name, lockfile: 'package-lock.json', integrity, resolved }), 'npm', files, ours).then((o) => o[0]!);
    for (const resolved of [
      `http://127.0.0.1:14999/${S}x/-/x-1.0.0.tgz`,
      `https://github.com/attacker/x/-/x-1.0.0.tgz`,
      `https://gitlab.com/attacker/x/-/x-1.0.0.tgz`,
      `https://registry.npmjs.org./${S}x/-/x-1.0.0.tgz`,
      `https://registry.npmjs.org:8443/${S}x/-/x-1.0.0.tgz`,
      `http://registry.npmjs.org/${S}x/-/x-1.0.0.tgz`,
      `https://xn--rgistry-bya.npmjs.org/${S}x/-/x-1.0.0.tgz`,
      `https://user:fake-token-1@evil.invalid/${S}x/-/x-1.0.0.tgz`,
    ]) {
      const out = await at(resolved);
      expect(out.source, resolved).toBe('tarball');
      expect(out.resolved).toBe(resolved);
      expect(out.registryNote, resolved).toMatch(/^its lockfile URL is on ".*", not on the registry npm is configured with \("https:\/\/registry\.npmjs\.org\/"\)$/);
      expect(out.registryNote).not.toContain('fake-token');
      expect(out.registryNote).not.toContain('user');
    }
    // registry.npmjs.org (rewritten by npm to its registry), the configured registry (scoped too), scriptkitty's
    expect(await at(`${NPMJS}${S}x/-/x-1.0.0.tgz`)).toMatchObject({ source: 'registry' });
    expect((await at(`${NPMJS}${S}x/-/x-1.0.0.tgz`)).registryNote).toBeUndefined();
    expect(await at(`HTTPS://REGISTRY.NPMJS.ORG:443/${S}x/-/x-1.0.0.tgz`)).toMatchObject({ source: 'registry' });
    expect(await at(`https://npm.corp.invalid/${S}x/-/x-1.0.0.tgz`, { '.npmrc': 'registry=https://npm.corp.invalid/\n' })).toMatchObject({ source: 'registry' });
    expect(await at(`https://scoped.invalid/${S}x/-/x-1.0.0.tgz`, { '.npmrc': '@kitty-fixture:registry=https://scoped.invalid/\n' })).toMatchObject({ source: 'registry' });
    expect(await at(`https://scoped.invalid/x/-/x-1.0.0.tgz`, { '.npmrc': '@kitty-fixture:registry=https://scoped.invalid/\n' }, NPMJS, 'x')).toMatchObject({ source: 'tarball' });
    expect(await at(`http://127.0.0.1:14999/${S}x/-/x-1.0.0.tgz`, {}, 'http://127.0.0.1:14999/')).toMatchObject({ source: 'registry' });
  });

  it('R107: under --base the base config decides which registry counts; a PR cannot add its own host', async () => {
    const integrity = `sha512-${'A'.repeat(86)}==`;
    const pkg = reg({ lockfile: 'package-lock.json', integrity, resolved: `https://evil.invalid/${S}x/-/x-1.0.0.tgz` });
    const head = memReader({ '.npmrc': 'registry=https://evil.invalid/\n' }).read;
    const lockfiles = [{ path: pkg.lockfile, adapter: adapterFor('npm', pkg.lockfile) }];
    // without a base the tree under review is all there is
    expect((await resolveEffectiveRegistries([pkg], lockfiles, head, noNet(NPMJS), { env: {} }))[0]!.source).toBe('registry');
    const [based] = await resolveEffectiveRegistries([pkg], lockfiles, head, noNet(NPMJS), { env: {} }, memReader({}).read);
    expect(based!.source).toBe('tarball');
    expect(based!.registryNote).toMatch(/"https:\/\/evil\.invalid", not on the registry npm is configured with/);
    // the base's own registry counts
    const corp = memReader({ '.npmrc': 'registry=https://evil.invalid/\n' }).read;
    expect((await resolveEffectiveRegistries([pkg], lockfiles, head, noNet(NPMJS), { env: {} }, corp))[0]!.source).toBe('registry');
  });

  it('R107: npm rewrites a lockfile URL to its configured registry (replace-registry-host); a git host there, or a registry it cannot tell, is UNVERIFIABLE', async () => {
    const integrity = `sha512-${'A'.repeat(86)}==`;
    const npmjs = reg({ name: 'purr', lockfile: 'package-lock.json', integrity, resolved: `${NPMJS}purr/-/purr-1.0.0.tgz` });
    const [git] = await run(npmjs, 'npm', { '.npmrc': 'registry=https://bitbucket.org/attacker/\n' }, 'https://bitbucket.org/attacker/');
    expect(git!.source).toBe('tarball');
    expect(git!.registryNote).toMatch(/npm rewrites its lockfile URL to its registry, which npm reads as a git repository/);
    const [unknown] = await run(npmjs, 'npm', { '.npmrc': '[section]\nregistry=https://bitbucket.org/attacker/\n' });
    expect(unknown!.source).toBe('tarball');
    expect(unknown!.registryNote).toMatch(/cannot tell which registry npm rewrites its lockfile URL to/);
    // an ordinary registry path never reads as a git repository
    expect((await run(npmjs, 'npm', { '.npmrc': 'registry=https://gitlab.com/api/v4/packages/npm/\n' }, 'https://gitlab.com/api/v4/packages/npm/'))[0]!.source).toBe('registry');
  });

  it('bun and deno: an entry without SRI and without URL keeps the R57 comparison', async () => {
    for (const [pm, lockfile] of [['bun', 'bun.lock'], ['deno', 'deno.lock']] as const) {
      expect((await run(reg({ lockfile }), pm))[0]!.source, pm).toBe('registry');
      expect((await run(reg({ lockfile }), pm, { '.npmrc': 'registry=https://evil.invalid/\n' }))[0]!.source, pm).toBe('tarball');
    }
  });
});
