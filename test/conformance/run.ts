/**
 * Real package-manager conformance (Task 19): for every scenario in test/scenarios.ts, a real package manager
 * writes the base and head lockfiles from a fake registry (test/fake-registry, npm tarball layout), and
 * `scriptkitty check --base HEAD --format json` must report exactly the scenario's `expected` findings, which the
 * committed golden test/conformance/golden/<pm>/<scenario>.json also holds (test/unit/conformance-goldens.test.ts
 * keeps the two equal).
 *
 *   npm run conformance -- <pmKey> [--update] [--keep] [--only=<scenario,...>]
 *   npm run conformance -- --check-pins           (scheduled: are the pinned versions the newest of their line?)
 *
 * pmKey is a key of PM_COMMANDS (npm@10, pnpm@10, yarn@1, yarn@4, bun@1, deno@2, ...); the package manager must be
 * on PATH at the exact version pm-commands.ts names (Yarn comes from the repository's devDependencies). --update
 * writes the golden of each scenario whose findings equal `expected`; --keep keeps each temporary project.
 *
 * The package manager only resolves: lockfile-only modes with scripts off (Yarn 1 has none, so it installs with
 * --ignore-scripts into a throwaway copy). Every run is isolated: its own HOME, caches and registry, an
 * environment of PATH plus what the run sets (no npm_config_*, YARN_*, BUN_*, DENO_*, CI or proxy variables from
 * the caller), and git dependencies come from local repositories (git+file://, or `git daemon` on 127.0.0.1). A
 * scenario a package manager cannot express is skipped with the reason pm-commands.ts gives, and reported.
 */
import { execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../../src/cli.js';
import type { Finding, PmId, Report } from '../../src/core/model.js';
import { detectLockfiles } from '../../src/lockfiles/detect.js';
import { fsExists, fsReader } from '../../src/util/fsread.js';
import { startFakeRegistry } from '../fake-registry/server.js';
import { SCENARIOS, type Dep, type Scenario, type ScenarioName } from '../scenarios.js';
import { PM_COMMANDS, ROOT, type Files, type Json, type PmCommand } from './pm-commands.js';

export const GOLDEN_DIR = join(ROOT, 'test', 'conformance', 'golden');
const S = '@kitty-fixture/';
const TIMEOUT = 180_000;

export interface Projected {
  kind: string;
  name: string;
  version?: string;
}

/** Names of the scenario's git dependencies (either side). */
export function gitNames(s: Scenario): Set<string> {
  return new Set([...s.base, ...s.head].filter((d) => d.gitCommit !== undefined).map((d) => d.name));
}

/**
 * The compared part of findings, sorted: `{kind, name, version}`, without the version of a finding on a git
 * dependency (R81: what a lockfile records as a git entry's version differs by package manager, bun.lock records
 * none and the ref stands in; runScenario checks those findings against the commit instead).
 */
export function project(findings: Pick<Finding, 'kind' | 'name' | 'version'>[], git: ReadonlySet<string>): Projected[] {
  const key = (f: Projected): string => `${f.kind}\0${f.name}\0${f.version ?? ''}`;
  return findings
    .map((f) => (f.version === undefined || git.has(f.name) ? { kind: f.kind, name: f.name } : { kind: f.kind, name: f.name, version: f.version }))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

export const goldenPath = (pm: PmId, scenario: ScenarioName): string => join(GOLDEN_DIR, pm, `${scenario}.json`);

export function readGolden(pm: PmId, scenario: ScenarioName): Projected[] | undefined {
  const p = goldenPath(pm, scenario);
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Projected[]) : undefined;
}

export interface Result {
  scenario: ScenarioName;
  status: 'pass' | 'fail' | 'skip';
  /** Skip reason or failure description. */
  reason?: string;
  actual?: Projected[];
  /** Things the package manager did that the table should mention (e.g. rewrote an input file). */
  notes: string[];
}

const run = (cmd: string, args: string[], cwd: string, env: Record<string, string>): Promise<{ code: number; out: string }> =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, env, encoding: 'utf8', timeout: TIMEOUT, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1;
      resolve({ code, out: `${stdout}${stderr}` });
    });
  });

/** PATH and the run's own HOME, caches and config locations; nothing else from the caller's environment. */
function isolatedEnv(dir: string, extra: Record<string, string> = {}): Record<string, string> {
  const home = join(dir, 'home');
  return {
    PATH: process.env['PATH'] ?? '',
    HOME: home,
    USERPROFILE: home,
    TMPDIR: join(dir, 'tmp'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    // npm and pnpm also read a global npmrc beside the node binary
    npm_config_globalconfig: join(dir, 'global-npmrc'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    BUN_INSTALL_CACHE_DIR: join(dir, 'bun-cache'),
    DENO_DIR: join(dir, 'deno-dir'),
    DENO_NO_UPDATE_CHECK: '1',
    DO_NOT_TRACK: '1',
    NO_COLOR: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'kitty',
    GIT_AUTHOR_EMAIL: 'kitty@example.invalid',
    GIT_COMMITTER_NAME: 'kitty',
    GIT_COMMITTER_EMAIL: 'kitty@example.invalid',
    ...extra,
  };
}

const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const baseName = (name: string): string => name.slice(name.lastIndexOf('/') + 1);

function put(root: string, files: Files): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

/** The input files of one side: package.json files, workspace list and approvals in this PM's own config. */
function sideFiles(c: PmCommand, s: (typeof SCENARIOS)[ScenarioName], deps: Dep[], approved: string[] | undefined, gitSpec: (d: Dep) => string): Files {
  const files: Files = {};
  const spec = (d: Dep): string => (d.gitCommit !== undefined ? gitSpec(d) : d.version);
  const declared = (w: string | undefined): Record<string, string> | undefined => {
    // sorted by name, as package managers write them back
    const ds = deps.filter((d) => d.workspace === w).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
    return ds.length === 0 ? undefined : Object.fromEntries(ds.map((d) => [d.name, spec(d)]));
  };
  const root: Json = { name: `${S}root`, version: '1.0.0', private: true };
  const members = Object.keys(s.workspaces ?? {});
  if (members.length > 0) c.workspaces(files, root, members.map((w) => `packages/${w}`));
  const rootDeps = declared(undefined);
  if (rootDeps !== undefined) root['dependencies'] = rootDeps;
  if (approved !== undefined) c.approve(files, root, approved);
  for (const w of members) {
    const m = s.workspaces![w]!;
    const pj: Json = { name: `${S}${w}`, version: '1.0.0' };
    if (m.scripts !== undefined) pj['scripts'] = m.scripts;
    const d = declared(w);
    if (d !== undefined) pj['dependencies'] = d;
    files[`packages/${w}/package.json`] = json(pj);
  }
  files['package.json'] = json(root);
  return files;
}

/**
 * Run the package manager's lockfile-only commands on a throwaway copy of the project and bring back only the
 * lockfile (no node_modules, caches or install state reach the tree under check). Input files the package
 * manager rewrote are noted.
 */
async function generateLockfile(
  c: PmCommand,
  dir: string,
  projectDir: string,
  inputs: Files,
  noDeps: boolean,
  registry: string,
  notes: string[],
  label: string,
): Promise<void> {
  const work = join(dir, `work-${label}`);
  rmSync(work, { recursive: true, force: true });
  cpSync(projectDir, work, { recursive: true, filter: (src) => !src.split(/[\\/]/).includes('.git') });
  // Yarn 4 treats a directory as a project of its own only with a lockfile in it
  if (c.pm === 'yarn-berry' && !existsSync(join(work, c.lockfile))) writeFileSync(join(work, c.lockfile), '');
  const env = isolatedEnv(dir, c.env?.(registry) ?? {});
  for (const args of c.lockOnly(registry)) {
    const r = await run(c.bin[0]!, [...c.bin.slice(1), ...args], work, env);
    if (r.code !== 0) throw new Error(`${label}: \`${[...c.bin, ...args].join(' ')}\` exited ${r.code}:\n${r.out.trim()}`);
  }
  const lock = join(work, c.lockfile);
  if (existsSync(lock)) writeFileSync(join(projectDir, c.lockfile), readFileSync(lock));
  else if (!noDeps) throw new Error(`${label}: the package manager wrote no ${c.lockfile}`);
  // a project without dependencies has no lockfile for some package managers (Bun): that side has none
  else notes.push(`${label}: no dependencies, and the package manager wrote no ${c.lockfile}`);
  for (const [rel, text] of Object.entries(inputs)) {
    const now = existsSync(join(work, rel)) ? readFileSync(join(work, rel), 'utf8') : undefined;
    if (now === undefined) notes.push(`${label}: the package manager deleted ${rel} (not kept)`);
    else if (now !== text) {
      const was = text.split('\n');
      const line = now.split('\n').findIndex((l, i) => l !== was[i]);
      notes.push(`${label}: the package manager rewrote ${rel} (not kept), from line ${line + 1}: ${JSON.stringify(now.split('\n').slice(line, line + 3).join('\n'))}`);
    }
  }
  rmSync(work, { recursive: true, force: true });
}

/** A free TCP port on 127.0.0.1 (for `git daemon`, which takes no port 0). */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as AddressInfo;
      srv.close(() => resolve(port));
    });
  });

interface GitServer {
  /** gitCommit of the scenario -> the dependency spec the package manager is given. */
  urls: Map<string, string>;
  /** gitCommit of the scenario -> the commit the harness created for it. */
  shas: Map<string, string>;
  close(): void;
}

/**
 * One local git repository per git dependency (its package.json at one commit), served as git+file://, or by
 * `git daemon` on 127.0.0.1 for a package manager that cannot fetch file:// repositories (Yarn 4).
 */
async function gitRepos(c: PmCommand, dir: string, deps: Dep[], env: Record<string, string>): Promise<GitServer> {
  const urls = new Map<string, string>();
  const made: { gitCommit: string; repo: string; sha: string }[] = [];
  for (const d of deps) {
    if (d.gitCommit === undefined || made.some((m) => m.gitCommit === d.gitCommit)) continue;
    const repo = `${baseName(d.name)}.git`;
    const at = join(dir, 'git', repo);
    put(at, { 'package.json': json({ name: d.name, version: d.version }) });
    for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', d.version]]) {
      const r = await run('git', args, at, env);
      if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.out}`);
    }
    const rev = await run('git', ['rev-parse', 'HEAD'], at, env);
    if (rev.code !== 0) throw new Error(`git rev-parse: ${rev.out}`);
    made.push({ gitCommit: d.gitCommit, repo, sha: rev.out.trim() });
  }
  const shas = new Map(made.map((m) => [m.gitCommit, m.sha]));
  if (made.length === 0 || c.gitDaemon !== true) {
    for (const m of made) urls.set(m.gitCommit, `git+file://${join(dir, 'git', m.repo)}#${m.sha}`);
    return { urls, shas, close: () => undefined };
  }
  const port = await freePort();
  const daemon = spawn('git', ['daemon', '--export-all', '--reuseaddr', '--listen=127.0.0.1', `--port=${port}`, `--base-path=${join(dir, 'git')}`, join(dir, 'git')], {
    env,
    stdio: 'ignore',
  });
  const base = `git://127.0.0.1:${port}/`;
  for (let i = 0; ; i++) {
    if ((await run('git', ['ls-remote', `${base}${made[0]!.repo}`], dir, env)).code === 0) break;
    if (i === 50 || daemon.exitCode !== null) {
      daemon.kill();
      throw new Error(`git daemon on port ${port} did not start`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  for (const m of made) urls.set(m.gitCommit, `${base}${m.repo}#${m.sha}`);
  return { urls, shas, close: () => daemon.kill() };
}

interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

async function cli(argv: string[], cwd: string, env: Record<string, string>): Promise<Captured> {
  let stdout = '';
  let stderr = '';
  const code = await main(argv, { cwd, env, stdout: (s) => (stdout += s), stderr: (s) => (stderr += s) });
  return { code, stdout, stderr };
}

function fail(reason: string, notes: string[], actual?: Projected[]): Result & { status: 'fail' } {
  return { scenario: '' as ScenarioName, status: 'fail', reason, notes, ...(actual !== undefined ? { actual } : {}) };
}

export interface RunOpts {
  /** Write the golden of a scenario whose findings equal its `expected`. */
  update?: boolean;
  /** Keep the temporary directory (lockfiles, project, git history) and name it in a note. */
  keep?: boolean;
}

export async function runScenario(key: string, name: ScenarioName, opts: RunOpts = {}): Promise<Result> {
  const c = PM_COMMANDS[key];
  if (c === undefined) throw new Error(`unknown package manager key ${key}`);
  const s = SCENARIOS[name];
  const notes: string[] = [];
  const skip = c.skip?.[name];
  if (skip !== undefined) return { scenario: name, status: 'skip', reason: skip, notes };
  const dir = mkdtempSync(join(tmpdir(), 'kitty-conformance-'));
  for (const d of ['home', 'tmp']) mkdirSync(join(dir, d));
  writeFileSync(join(dir, 'global-npmrc'), '');
  const reg = await startFakeRegistry(s.registry, { registryLayout: true });
  let gitServer: GitServer | undefined;
  try {
    const r = await (async (): Promise<Result> => {
      const env = isolatedEnv(dir);
      const repos = await gitRepos(c, dir, [...s.base, ...s.head], env);
      gitServer = repos;
      const urls = repos.urls;
      const gitSpec = (d: Dep): string => urls.get(d.gitCommit!)!;
      const proj = join(dir, 'project');
      mkdirSync(proj);
      // scriptkitty sees the registry the package manager used (npm_config_registry, or Yarn's own setting)
      const checkEnv = isolatedEnv(dir, { NPM_CONFIG_REGISTRY: reg.url, ...(c.env?.(reg.url) ?? {}) });

      const base = sideFiles(c, s, s.base, s.allowScripts?.base, gitSpec);
      put(proj, base);
      await generateLockfile(c, dir, proj, base, s.base.length === 0, reg.url, notes, 'base');
      if (s.pins !== undefined) {
        const names = [...new Set(s.pins.map((p) => p.slice(0, p.lastIndexOf('@'))))];
        const a = await cli(['approve', ...names], proj, checkEnv);
        if (a.code !== 0) return fail(`scriptkitty approve exited ${a.code}: ${a.stderr.trim()}`, notes);
        // `approved <name>@<version> ...`; a git entry's version is whatever the lockfile records for it (bun.lock: the
        // resolution), so git pins are matched by name
        const approved = a.stdout.trim().split('\n').map((l) => l.split(' ')[1]!);
        const isGit = (spec: string): boolean => s.base.some((d) => d.gitCommit !== undefined && spec.startsWith(`${d.name}@`));
        const covered = s.pins.every((p) => approved.some((x) => (isGit(p) ? x.startsWith(p.slice(0, p.lastIndexOf('@') + 1)) : x === p)));
        if (!covered || approved.length !== s.pins.length) return fail(`approve pinned ${approved.join(', ')}; scenario pins ${s.pins.join(', ')}`, notes);
      }
      for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'base']]) {
        const g = await run('git', args, proj, env);
        if (g.code !== 0) throw new Error(`git ${args[0]}: ${g.out}`);
      }

      const head = sideFiles(c, s, s.head, s.allowScripts?.head, gitSpec);
      for (const rel of Object.keys(base)) if (!(rel in head)) rmSync(join(proj, rel));
      put(proj, head);
      await generateLockfile(c, dir, proj, head, s.head.length === 0, reg.url, notes, 'head');

      // the head lockfile holds every head dependency (an empty finding list must not come from a lockfile without them)
      const [lock, ...more] = await detectLockfiles(fsReader(proj), fsExists(proj));
      if (lock === undefined || more.length > 0 || lock.path !== c.lockfile || lock.adapter.pm !== c.pm) {
        return fail(`expected one ${c.lockfile} read as ${c.pm}`, notes);
      }
      const pkgs = lock.adapter.parse(lock.content, lock.path);
      for (const d of s.head) {
        const hit = pkgs.some((p) => p.name === d.name && (d.gitCommit !== undefined || p.version === d.version));
        if (!hit) return fail(`head ${c.lockfile} has no entry for ${d.name}@${d.version}`, notes);
      }

      const res = await cli(['check', '--base', 'HEAD', '--format', 'json'], proj, checkEnv);
      if (res.code !== 0) return fail(`scriptkitty check exited ${res.code}: ${res.stderr.trim()}`, notes);
      const report = JSON.parse(res.stdout) as Report;
      if (res.stderr.trim() !== '') notes.push(`check stderr: ${res.stderr.trim()}`);
      const git = gitNames(s);
      const actual = project(report.findings, git);
      const expected = project(s.expected, git);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        const detail = report.findings.map((f) => `    ${f.kind} ${f.name}@${f.version ?? '-'}: ${f.detail}`).join('\n');
        return fail(`findings differ from expected ${JSON.stringify(expected)}:\n${detail || '    (no findings)'}`, notes, actual);
      }
      // R81: a finding on a git dependency names the harness's commit: its reported version is the ref holding the
      // commit (bun.lock), or the package version of a lockfile entry pinned to that commit.
      for (const f of report.findings.filter((x) => git.has(x.name))) {
        const dep = s.head.find((d) => d.name === f.name && d.gitCommit !== undefined)!;
        const sha = repos.shas.get(dep.gitCommit!)!;
        const pinned = pkgs.some((p) => p.name === f.name && p.version === f.version && (p.commit === sha || (p.resolved ?? '').includes(sha)));
        if (!(f.version ?? '').includes(sha) && !(f.version === dep.version && pinned)) {
          return fail(`${f.kind} ${f.name} is reported as ${f.version ?? '(no version)'}, which names neither commit ${sha} nor a lockfile entry at it`, notes, actual);
        }
      }
      // The head's own approvals must be ones scriptkitty reads (without a base they count), or a scenario where
      // they must not count would pass whether or not this package manager's config was understood.
      const approvedInHead = s.allowScripts?.head ?? [];
      if (approvedInHead.length > 0) {
        const nb = await cli(['check', '--format', 'json'], proj, checkEnv);
        if (nb.code !== 0) return fail(`scriptkitty check (no base) exited ${nb.code}: ${nb.stderr.trim()}`, notes);
        const seen = (JSON.parse(nb.stdout) as Report).findings.filter((f) => f.kind === 'PM_APPROVED_UNPINNED').map((f) => f.name);
        for (const n of approvedInHead) if (!seen.includes(n)) return fail(`the head approval of ${n} in ${c.pm} config is not read as an approval`, notes);
      }
      if (opts.update === true) {
        mkdirSync(join(GOLDEN_DIR, c.pm), { recursive: true });
        writeFileSync(goldenPath(c.pm, name), json(actual));
      }
      const golden = readGolden(c.pm, name);
      if (golden === undefined) return fail(`no golden ${goldenPath(c.pm, name)} (run with --update)`, notes, actual);
      if (JSON.stringify(golden) !== JSON.stringify(actual)) return fail(`golden ${JSON.stringify(golden)} differs from findings`, notes, actual);
      return { scenario: name, status: 'pass', actual, notes };
    })();
    return { ...r, scenario: name };
  } catch (e) {
    return { scenario: name, status: 'fail', reason: e instanceof Error ? e.message : String(e), notes };
  } finally {
    gitServer?.close();
    await reg.close();
    if (opts.keep === true) notes.push(`kept ${dir}`);
    else rmSync(dir, { recursive: true, force: true });
  }
}

/** Run the package manager outside any project (version and help output). */
async function pmOutput(c: PmCommand, args: string[]): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'kitty-conformance-'));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'tmp'));
  try {
    const r = await run(c.bin[0]!, [...c.bin.slice(1), ...args], dir, isolatedEnv(dir, c.env?.('http://127.0.0.1/') ?? {}));
    if (r.code !== 0) throw new Error(`\`${[...c.bin, ...args].join(' ')}\` exited ${r.code}: ${r.out.trim()}`);
    return r.out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Every flag the lockfile commands pass must be one `<bin> <command> --help` lists (a renamed flag fails here). */
async function verifyFlags(c: PmCommand): Promise<string[]> {
  const checked: string[] = [];
  for (const args of c.lockOnly('http://127.0.0.1/')) {
    const help = await pmOutput(c, [args[0]!, '--help']);
    for (const flag of args.filter((a) => a.startsWith('--')).map((a) => a.replace(/=.*$/, ''))) {
      if (c.helpExempt?.includes(flag)) continue;
      if (!help.includes(flag)) throw new Error(`\`${[...c.bin, args[0]!].join(' ')} --help\` does not list ${flag}:\n${help.trim()}`);
      checked.push(`${args[0]!} ${flag}`);
    }
  }
  return checked;
}

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;
const cmpStable = (a: string, b: string): number => {
  const x = STABLE.exec(a)!.slice(1).map(Number);
  const y = STABLE.exec(b)!.slice(1).map(Number);
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
};

/** Every stable version of a package manager's release package on the npm registry. */
async function publishedVersions(c: PmCommand): Promise<string[]> {
  const url = `https://registry.npmjs.org/${c.releases.replace('/', '%2f')}`;
  const r = await fetch(url, { headers: { accept: 'application/vnd.npm.install-v1+json' } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Object.keys(((await r.json()) as { versions: Record<string, unknown> }).versions).filter((v) => STABLE.test(v));
}

/**
 * The scheduled pin check: each pinned version against the newest stable release of the same major line (the
 * pmKey's `@<major>`). Pins only move when someone bumps them, so this is what notices a new release.
 */
export async function checkPins(): Promise<boolean> {
  let current = true;
  for (const [key, c] of Object.entries(PM_COMMANDS)) {
    const major = key.slice(key.indexOf('@') + 1);
    const line = (await publishedVersions(c)).filter((v) => v.split('.')[0] === major).sort(cmpStable);
    const latest = line.at(-1);
    const behind = latest === undefined || cmpStable(c.version, latest) < 0;
    if (behind) current = false;
    process.stdout.write(`${behind ? 'BEHIND' : 'CURRENT'} ${key}: pinned ${c.version}, latest ${latest ?? '(none found)'}\n`);
  }
  return current;
}

/**
 * The in-process `scriptkitty` spawns git with this process's environment (src/util/git.ts): point HOME at an
 * empty directory and turn off the system and global git config, so the caller's git setup cannot change what
 * `check --base HEAD` reads.
 */
function isolateOwnGit(): void {
  const home = mkdtempSync(join(tmpdir(), 'kitty-conformance-home-'));
  process.on('exit', () => rmSync(home, { recursive: true, force: true }));
  process.env['HOME'] = home;
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
  process.env['GIT_CONFIG_GLOBAL'] = devNull;
}

export async function runConformance(key: string, opts: RunOpts & { only?: ScenarioName[] } = {}): Promise<Result[]> {
  const c = PM_COMMANDS[key];
  if (c === undefined) throw new Error(`unknown package manager ${JSON.stringify(key)}; one of ${Object.keys(PM_COMMANDS).join(', ')}`);
  isolateOwnGit();
  const v = (await pmOutput(c, ['--version'])).trim();
  // `deno --version` prints `deno 2.9.9 (...)`; the others print the bare version
  if (!new RegExp(`(?:^|\\s)${c.version.replaceAll('.', '\\.')}(?:\\s|$)`).test(v.split('\n')[0]!)) {
    throw new Error(`${key}: \`${c.bin.join(' ')} --version\` printed ${JSON.stringify(v)}, expected ${c.version}`);
  }
  process.stdout.write(`conformance ${key}: ${v.split('\n')[0]} (${c.bin.join(' ')})\n`);
  process.stdout.write(`conformance ${key}: flags listed by --help: ${(await verifyFlags(c)).join(', ')}\n`);
  const out: Result[] = [];
  for (const name of opts.only ?? (Object.keys(SCENARIOS) as ScenarioName[])) {
    const r = await runScenario(key, name, opts);
    out.push(r);
    const head = r.status === 'pass' ? 'PASS' : r.status === 'skip' ? 'SKIP' : 'FAIL';
    process.stdout.write(`${head} ${key} ${name}${r.reason !== undefined ? `: ${r.reason}` : ''}\n`);
    for (const n of r.notes) process.stdout.write(`  note: ${n}\n`);
  }
  const n = (s: Result['status']): number => out.filter((r) => r.status === s).length;
  process.stdout.write(`conformance ${key}: ${n('pass')} passed, ${n('fail')} failed, ${n('skip')} skipped\n`);
  return out;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const update = args.includes('--update');
  const keep = args.includes('--keep');
  const only = args.filter((a) => a.startsWith('--only=')).flatMap((a) => a.slice('--only='.length).split(',')) as ScenarioName[];
  const keys = args.filter((a) => !a.startsWith('--'));
  if (args.includes('--check-pins')) {
    checkPins().then(
      (ok) => process.exit(ok ? 0 : 1),
      (e: unknown) => {
        process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
        process.exit(1);
      },
    );
  } else if (keys.length !== 1) {
    process.stderr.write(`usage: npm run conformance -- <${Object.keys(PM_COMMANDS).join('|')}> [--update] [--keep] [--only=<scenario,...>]\n       npm run conformance -- --check-pins\n`);
    process.exit(2);
  } else runConformance(keys[0]!, { update, keep, ...(only.length > 0 ? { only } : {}) }).then(
    (rs) => process.exit(rs.some((r) => r.status === 'fail') ? 1 : 0),
    (e: unknown) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(1);
    },
  );
}
