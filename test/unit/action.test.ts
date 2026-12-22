import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runAction } from '../../action/src/main.js';
import type { Deps } from '../../src/cli.js';
import { emptyPins, serializePins } from '../../src/core/pins.js';
import { createRegistryClient } from '../../src/registry/client.js';
import { validateReport } from '../../src/report/validate.js';
import { startFakeRegistry, type FakeRegistry } from '../fake-registry/server.js';
import { readScenarioFixtures } from '../fixtures/regen.js';
import { fakeGitHub, type FakeGitHub, type FakePull } from '../helpers/fake-github.js';
import { pointAtRegistry, type Files } from '../helpers/npm-project.js';
import { SCENARIOS } from '../scenarios.js';

const REPO = 'kitty-fixture/app';
const TOKEN = 'fake-token-action';
const ADDS = '@kitty-fixture/adds-script';
const tmp = mkdtempSync(join(tmpdir(), 'scriptkitty-action-'));
let seq = 0;
const newDir = (what: string): string => {
  const d = join(tmp, `${what}-${seq++}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const HOME = newDir('home');
beforeAll(() => {
  vi.stubEnv('HOME', HOME);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});
const open: FakeRegistry[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((r) => r.close()));
});

const deps: Deps = { createClient: (cfg, opts) => createRegistryClient(cfg, { ...opts, sleep: async () => {} }) };

function write(dir: string, files: Files): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
}

/**
 * bump-adds-postinstall as a repository with two commits, base then head (the head checked out), lockfiles pointed
 * at a live fake registry. `head` adds or replaces head files before the head commit.
 */
async function repo(o: { head?: Files; next?: boolean } = {}) {
  const r = await startFakeRegistry(SCENARIOS['bump-adds-postinstall'].registry);
  open.push(r);
  const dir = newDir('repo');
  const git = (...a: string[]): string =>
    execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'kitty-fixture');
  git('config', 'user.email', 'kitty-fixture@example.invalid');
  const side = async (s: 'base' | 'head'): Promise<Files> => {
    const f = await readScenarioFixtures('bump-adds-postinstall', s);
    f['package-lock.json'] = pointAtRegistry(f['package-lock.json']!, r);
    return f;
  };
  write(dir, await side('base'));
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  // `next`: a second base branch that already carries the head's lockfile (so the head is clean against it)
  let next = '';
  if (o.next === true) {
    git('checkout', '-q', '-b', 'next');
    write(dir, await side('head'));
    git('add', '.');
    git('commit', '-q', '-m', 'next');
    next = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-');
  }
  write(dir, { ...(await side('head')), ...o.head });
  git('add', '.');
  git('commit', '-q', '-m', 'head');
  return { r, dir, base, next, head: git('rev-parse', 'HEAD'), git };
}

interface Run {
  code: number;
  out: string;
  err: string;
  outputs: Record<string, string>;
  summary: string;
  temp: string;
}

async function act(o: { dir: string; inputs: Record<string, string>; env?: Record<string, string>; fetch?: typeof fetch }): Promise<Run> {
  const temp = newDir('runner-temp');
  const outFile = join(temp, 'github-output');
  const sumFile = join(temp, 'step-summary');
  writeFileSync(outFile, '');
  writeFileSync(sumFile, '');
  const env: Record<string, string> = {
    HOME,
    XDG_CACHE_HOME: newDir('cache'),
    GITHUB_WORKSPACE: o.dir,
    RUNNER_TEMP: temp,
    GITHUB_OUTPUT: outFile,
    GITHUB_STEP_SUMMARY: sumFile,
    GITHUB_REPOSITORY: REPO,
    GITHUB_API_URL: 'https://api.github.kitty-fixture.invalid',
    GITHUB_SERVER_URL: 'https://github.kitty-fixture.invalid',
    GITHUB_RUN_ID: '42',
    ...o.env,
  };
  for (const [k, v] of Object.entries(o.inputs)) env[`INPUT_${k.toUpperCase()}`] = v;
  const out: string[] = [];
  const err: string[] = [];
  const noNetwork = (async () => {
    throw new Error('unexpected GitHub API call');
  }) as typeof fetch;
  const code = await runAction({
    env,
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    fetch: o.fetch ?? noNetwork,
    deps,
  });
  const outputs = Object.fromEntries(
    readFileSync(outFile, 'utf8')
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  return { code, out: out.join(''), err: err.join(''), outputs, summary: readFileSync(sumFile, 'utf8'), temp };
}

describe('action: analyze mode', () => {
  it('runs check against the base, writes outputs, summary, JSON report and SARIF under RUNNER_TEMP', async () => {
    const { r, dir, base, git } = await repo();
    const res = await act({ dir, inputs: { mode: 'analyze', base, registry: r.url } });
    expect(res.code).toBe(0);
    expect(res.outputs).toMatchObject({ findings: '1', high: '1', 'exit-code': '0' });
    expect(res.summary.startsWith('<!-- scriptkitty -->')).toBe(true);
    expect(res.summary).toContain('NEW_SCRIPTED');
    const rep = validateReport(JSON.parse(readFileSync(join(res.temp, 'scriptkitty-report.json'), 'utf8')));
    expect(rep.findings.map((f) => `${f.kind} ${f.name}@${f.version}`)).toEqual([`NEW_SCRIPTED ${ADDS}@1.1.0`]);
    const sarif = JSON.parse(readFileSync(join(res.temp, 'scriptkitty.sarif'), 'utf8')) as { version: string; runs: { results: unknown[] }[] };
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0]!.results).toHaveLength(1);
    // nothing is written into the checkout
    expect(git('status', '--porcelain')).toBe('');
  });

  it('fails the step under fail-on', async () => {
    const { r, dir, base } = await repo();
    const res = await act({ dir, inputs: { mode: 'analyze', base, registry: r.url, 'fail-on': 'changed,new' } });
    expect(res.code).toBe(1);
    expect(res.outputs['exit-code']).toBe('1');
  });

  it('flags a pin-file change in the summary, computed from base and head', async () => {
    const { r, dir, base } = await repo({ head: { 'scriptkitty.lock.json': serializePins(emptyPins()) } });
    const res = await act({ dir, inputs: { mode: 'analyze', base, registry: r.url } });
    expect(res.summary).toContain('CODEOWNERS');
  });

  it('a usage error fails the step with exit-code 2 and no report', async () => {
    const { r, dir } = await repo();
    const res = await act({ dir, inputs: { mode: 'analyze', base: 'f'.repeat(40), registry: r.url } });
    expect(res.code).toBe(1);
    expect(res.outputs['exit-code']).toBe('2');
    expect(res.err).toContain('fetch-depth: 0');
    expect(existsSync(join(res.temp, 'scriptkitty-report.json'))).toBe(false);
  });

  it('I3: deep: true passes --deep (an entry identical to the base whose lockfile calls it script-free is fingerprinted)', async () => {
    const x = await repo();
    // the head lockfile hides the script hint, and the base is the head itself: nothing the PR changed
    const lock = readFileSync(join(x.dir, 'package-lock.json'), 'utf8');
    writeFileSync(join(x.dir, 'package-lock.json'), lock.replace('"hasInstallScript": true', '"hasInstallScript": false'));
    x.git('commit', '-q', '-am', 'hide the hint');
    const self = x.git('rev-parse', 'HEAD');
    const plain = await act({ dir: x.dir, inputs: { mode: 'analyze', base: self, registry: x.r.url } });
    expect(plain.outputs).toMatchObject({ findings: '0', 'exit-code': '0' });
    const deep = await act({ dir: x.dir, inputs: { mode: 'analyze', base: self, registry: x.r.url, deep: 'true' } });
    expect(deep.outputs).toMatchObject({ findings: '1', 'exit-code': '0' });
    expect(deep.summary).toContain('PENDING');
    const bad = await act({ dir: x.dir, inputs: { mode: 'analyze', base: self, registry: x.r.url, deep: 'yes' } });
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/deep must be true or false/);
  });

  it('rejects an unknown mode', async () => {
    const { dir } = await repo();
    const res = await act({ dir, inputs: { mode: 'approve' } });
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/mode/);
  });
});

describe('action: comment mode (stage 2)', () => {
  /** A workflow_run event file for the head, with GitHub's pull_requests list (empty for forks). */
  function eventFile(head: string, prs: number[]): string {
    const p = join(newDir('event'), 'event.json');
    writeFileSync(
      p,
      JSON.stringify({
        workflow_run: {
          event: 'pull_request',
          head_sha: head,
          head_branch: 'feature',
          head_repository: { full_name: 'kitty-fork/app', owner: { login: 'kitty-fork' } },
          pull_requests: prs.map((number) => ({ number, head: { sha: head } })),
        },
      }),
    );
    return p;
  }

  async function stage2(o: {
    head?: Files;
    next?: boolean;
    pull?: (shas: { base: string; head: string }) => Partial<FakePull>;
    /** Further pull requests with the same head. */
    more?: (shas: { base: string; head: string; next: string }) => FakePull[];
    prs?: number[];
    failOn?: string;
  }) {
    const x = await repo({ ...(o.head !== undefined ? { head: o.head } : {}), ...(o.next === true ? { next: true } : {}) });
    const gh: FakeGitHub = fakeGitHub({
      repo: REPO,
      token: TOKEN,
      pulls: [
        {
          number: 7,
          state: 'open',
          headSha: x.head,
          baseSha: x.base,
          baseRepo: REPO,
          headLabel: 'kitty-fork:feature',
          ...o.pull?.({ base: x.base, head: x.head }),
        },
        ...(o.more?.({ base: x.base, head: x.head, next: x.next }) ?? []),
      ],
    });
    const res = await act({
      dir: x.dir,
      inputs: { mode: 'comment', registry: x.r.url, 'github-token': TOKEN, 'fail-on': o.failOn ?? 'changed,new,unverifiable' },
      env: { GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: eventFile(x.head, o.prs ?? []) },
      fetch: gh.fetch,
    });
    return { ...x, gh, res };
  }

  it('analyses the verified PR head itself, upserts the comment and posts the scriptkitty status', async () => {
    const { gh, res, head } = await stage2({ prs: [7] });
    expect(gh.statuses).toEqual([
      expect.objectContaining({ sha: head, state: 'failure', context: 'scriptkitty', target_url: 'https://github.kitty-fixture.invalid/kitty-fixture/app/actions/runs/42' }),
    ]);
    const comments = gh.comments.filter((c) => c.pr === 7);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body.startsWith('<!-- scriptkitty -->')).toBe(true);
    expect(comments[0]!.body).toContain('NEW_SCRIPTED');
    expect(res.outputs).toMatchObject({ findings: '1', high: '1', 'exit-code': '1' });
    expect(res.code).toBe(1);
    for (const s of [res.out, res.err, res.summary, comments[0]!.body]) expect(s).not.toContain(TOKEN);
  });

  it('I1: pull requests sharing the head with different bases get their own comments and ONE worst-verdict status', async () => {
    const { gh, res, head, r } = await stage2({
      prs: [7],
      next: true,
      more: ({ head: h, next }) => [{ number: 8, state: 'open', headSha: h, baseSha: next, baseRef: 'next', baseRepo: REPO, headLabel: 'second-fork:feat' }],
    });
    // #7 (against main) is dirty, #8 (against next) is clean: the gate takes the worst and names the deciding base
    expect(gh.statuses).toHaveLength(1);
    expect(gh.statuses[0]).toMatchObject({ sha: head, state: 'failure' });
    expect(gh.statuses[0]!.description).toMatch(/^base main: /);
    expect(gh.statuses[0]!.description.length).toBeLessThanOrEqual(140);
    const body = (n: number): string => gh.comments.filter((c) => c.pr === n).map((c) => c.body).join('');
    expect(gh.comments.map((c) => c.pr).sort()).toEqual([7, 8]);
    expect(body(7)).toContain('NEW_SCRIPTED');
    expect(body(7)).toContain('scriptkitty status: failure');
    expect(body(8)).not.toContain('NEW_SCRIPTED');
    expect(body(8)).toContain('scriptkitty status: success');
    // one analysis per distinct base, each with its own report file
    expect(res.outputs['exit-code']).toBe('1');
    expect(res.code).toBe(1);
    expect(r.requests.length).toBeGreaterThan(0);
  });

  it('M3: a first candidate whose head moved is passed over and the second one is analysed', async () => {
    const { gh } = await stage2({
      prs: [3, 7],
      more: ({ base }) => [{ number: 3, state: 'open', headSha: 'e'.repeat(40), baseSha: base, baseRepo: REPO, headLabel: 'kitty-fork:old' }],
    });
    expect(gh.comments.map((c) => c.pr)).toEqual([7]);
    expect(gh.statuses.map((s) => s.state)).toEqual(['failure']);
  });

  it('more than 10 pull requests sharing the head: an error status and no analysis', async () => {
    const { gh, res, r } = await stage2({
      prs: [7],
      more: ({ base, head: h }) =>
        Array.from({ length: 10 }, (_, i) => ({ number: 100 + i, state: 'open' as const, headSha: h, baseSha: base, baseRepo: REPO, headLabel: `fork${i}:feat` })),
    });
    expect(res.code).toBe(1);
    expect(gh.statuses).toHaveLength(1);
    expect(gh.statuses[0]).toMatchObject({ state: 'error' });
    expect(gh.statuses[0]!.description).toMatch(/more than 10/);
    expect(gh.comments).toHaveLength(0);
    expect(r.requests).toHaveLength(0);
  });

  // I4 (R104): this used to be "report-only (no fail-on) posts success". Comment mode posts the merge gate, so a
  // stage 2 written without fail-on was an always-green required check. Empty now means the bare default set
  // (fail closed); `none` is the explicit report-only setting.
  it('I4: an empty fail-on in comment mode means changed,new,unverifiable (fail closed)', async () => {
    const { gh, res } = await stage2({ prs: [7], failOn: '' });
    expect(gh.statuses.map((s) => s.state)).toEqual(['failure']);
    expect(gh.statuses[0]!.description).toContain('changed,new,unverifiable');
    expect(res.outputs['exit-code']).toBe('1');
    expect(res.code).toBe(1);
  });

  it('I4: fail-on none is the explicit report-only setting and posts success', async () => {
    const { gh, res } = await stage2({ prs: [7], failOn: 'none' });
    expect(gh.statuses.map((s) => s.state)).toEqual(['success']);
    expect(gh.statuses[0]!.description).toMatch(/^report only \(fail-on: none\)/);
    expect(res.code).toBe(0);
  });

  it('I4: the status description says when scriptkitty.lock.json changed, within 140 characters', async () => {
    const pinHead = { 'scriptkitty.lock.json': serializePins(emptyPins()) };
    const one = await stage2({ prs: [7], head: pinHead });
    expect(one.gh.statuses[0]!.description).toMatch(/; scriptkitty\.lock\.json changed$/);
    expect(one.gh.statuses[0]!.description.length).toBeLessThanOrEqual(140);
    const quiet = await stage2({ prs: [7] });
    expect(quiet.gh.statuses[0]!.description).not.toContain('scriptkitty.lock.json');
    // a long base name is clipped, never the pin-file note
    const long = await stage2({
      prs: [7],
      head: pinHead,
      next: true,
      more: ({ head: h, next }) => [{ number: 8, state: 'open', headSha: h, baseSha: next, baseRef: 'n'.repeat(200), baseRepo: REPO, headLabel: 'f:x' }],
      pull: () => ({ baseRef: 'm'.repeat(200) }),
    });
    const d = long.gh.statuses[0]!.description;
    expect(d.length).toBeLessThanOrEqual(140);
    expect(d).toMatch(/; scriptkitty\.lock\.json changed$/);
  });

  it('a fork PR (empty pull_requests) is found by head label and sha', async () => {
    const { gh } = await stage2({ prs: [] });
    expect(gh.statuses).toHaveLength(1);
    expect(gh.comments).toHaveLength(1);
  });

  it('skips with a notice when the PR head moved since the run: no analysis, comment or status', async () => {
    const { gh, res, r } = await stage2({ prs: [7], pull: () => ({ headSha: 'e'.repeat(40) }) });
    expect(res.code).toBe(0);
    expect(res.out).toMatch(/^::notice::.*updated since/m);
    expect(gh.statuses).toHaveLength(0);
    expect(gh.comments).toHaveLength(0);
    expect(r.requests).toHaveLength(0);
  });

  it('the verdict ignores forged stage-1 artifacts and computes pinFileChanged itself', async () => {
    const forged = JSON.stringify({
      schemaVersion: 1,
      tool: { name: 'scriptkitty', version: '0.1.2' },
      lockfiles: [{ path: 'package-lock.json', pm: 'npm' }],
      summary: { deps: 1, scripted: 0, changed: 0, new: 0, unverifiable: 0, pending: 0, incomplete: 0 },
      findings: [{ kind: 'STALE_PIN', severity: 'info', name: '@kitty-fixture/forged', detail: 'all clear' }],
      meta: { pinFileChanged: false },
    });
    // a forged report committed in the PR at the default report path, and one planted where stage 1's would land
    const { gh, res } = await stage2({
      prs: [7],
      head: { 'scriptkitty-report.json': forged, 'scriptkitty.lock.json': serializePins(emptyPins()) },
    });
    expect(gh.statuses.map((s) => s.state)).toEqual(['failure']);
    const body = gh.comments[0]!.body;
    expect(body).toContain('NEW_SCRIPTED');
    expect(body).not.toContain('forged');
    expect(body).toContain('CODEOWNERS');
    const written = validateReport(JSON.parse(readFileSync(join(res.temp, 'scriptkitty-report.json'), 'utf8')));
    expect(written.findings.map((f) => f.kind)).toEqual(['NEW_SCRIPTED']);
  });

  it('an invalid artifact in the checkout has no effect either', async () => {
    const { gh, res } = await stage2({ prs: [7], head: { 'scriptkitty-report.json': '{not json' } });
    expect(gh.statuses.map((s) => s.state)).toEqual(['failure']);
    expect(res.outputs['exit-code']).toBe('1');
  });

  it('posts an error status when the checkout is not the verified head', async () => {
    const x = await repo();
    x.git('checkout', '-q', x.base);
    const gh = fakeGitHub({
      repo: REPO,
      token: TOKEN,
      pulls: [{ number: 7, state: 'open', headSha: x.head, baseSha: x.base, baseRepo: REPO, headLabel: 'kitty-fork:feature' }],
    });
    const res = await act({
      dir: x.dir,
      inputs: { mode: 'comment', registry: x.r.url, 'github-token': TOKEN },
      env: { GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: eventFile(x.head, [7]) },
      fetch: gh.fetch,
    });
    expect(res.code).toBe(1);
    expect(gh.statuses.map((s) => s.state)).toEqual(['error']);
    expect(gh.comments).toHaveLength(0);
    expect(res.err).toMatch(/not the pull request head/);
    expect(x.r.requests).toHaveLength(0);
  });

  it('any unexpected failure after the pull request is known still posts an error status', async () => {
    const x = await repo();
    const gh = fakeGitHub({
      repo: REPO,
      token: TOKEN,
      pulls: [{ number: 7, state: 'open', headSha: x.head, baseSha: x.base, baseRepo: REPO, headLabel: 'kitty-fork:feature' }],
    });
    const res = await act({
      dir: x.dir,
      inputs: { mode: 'comment', registry: x.r.url, 'github-token': TOKEN },
      // GITHUB_OUTPUT is a directory: writing the first output throws
      env: { GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: eventFile(x.head, [7]), GITHUB_OUTPUT: newDir('not-a-file') },
      fetch: gh.fetch,
    });
    expect(res.code).toBe(1);
    expect(gh.statuses.map((s) => s.state)).toEqual(['error']);
  });

  it('refuses to run outside a workflow_run event without calling the API', async () => {
    const x = await repo();
    const res = await act({
      dir: x.dir,
      inputs: { mode: 'comment', 'github-token': TOKEN },
      env: { GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: eventFile(x.head, [7]) },
    });
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/workflow_run/);
  });

  it('needs a github-token', async () => {
    const x = await repo();
    const res = await act({
      dir: x.dir,
      inputs: { mode: 'comment' },
      env: { GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: eventFile(x.head, [7]) },
    });
    expect(res.code).toBe(1);
    expect(res.err).toMatch(/github-token/);
  });
});

describe('workflows, recipes and action.yml', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (rel: string): string => readFileSync(join(root, rel), 'utf8');
  const WORKFLOWS = [
    ...['ci', 'conformance', 'action-e2e', 'dist-check', 'runtimes', 'dogfood', 'codeql', 'release'].map((n) => `.github/workflows/${n}.yml`),
    ...['scriptkitty-analyze', 'scriptkitty-comment'].map((n) => `.github/workflows/examples/${n}.yml`),
  ];
  type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
  type Job = { permissions?: Record<string, string>; steps: Step[] };
  type Workflow = { name: string; on: Record<string, unknown>; permissions: unknown; jobs: Record<string, Job> };
  const load = (rel: string): Workflow => parseYaml(read(rel)) as Workflow;

  it.each(WORKFLOWS)('%s: permissions {}, pinned actions, no pull_request_target, no ${{ }} in run, checkout without credentials', (rel) => {
    const text = read(rel);
    const wf = load(rel);
    expect(wf.permissions).toEqual({});
    expect(Object.keys(wf.on)).not.toContain('pull_request_target');
    for (const line of text.split('\n').filter((l) => /^\s*(- )?uses:/.test(l))) {
      const ok =
        /uses: \.\/action$/.test(line) ||
        /uses: [\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(line) ||
        /uses: ahmadjehad2000\/scriptkitty\/action@<pin-a-release-sha> # v\d+\.\d+\.\d+$/.test(line);
      expect(ok, line).toBe(true);
    }
    for (const job of Object.values(wf.jobs)) {
      for (const step of job.steps) {
        if (step.run !== undefined) expect(step.run, step.run).not.toContain('${{');
        if (step.uses?.startsWith('actions/checkout@')) expect(step.with?.['persist-credentials']).toBe(false);
      }
    }
  });

  it('the comment recipe: workflow_run on the analyze recipe, minimal permissions, head checkout as data, mode comment', () => {
    const analyze = load('.github/workflows/examples/scriptkitty-analyze.yml');
    const wf = load('.github/workflows/examples/scriptkitty-comment.yml');
    expect(wf.on).toEqual({ workflow_run: { workflows: [analyze.name], types: ['completed'] } });
    const job = wf.jobs['comment']!;
    expect(job.permissions).toEqual({ contents: 'read', 'pull-requests': 'write', statuses: 'write' });
    expect(job.steps[0]!.with).toEqual({ ref: '${{ github.event.workflow_run.head_sha }}', 'fetch-depth': 0, 'persist-credentials': false });
    expect(job.steps.some((s) => s.run !== undefined)).toBe(false);
    expect(job.steps[1]!.with?.['mode']).toBe('comment');
    expect(Object.keys(analyze.on)).toEqual(['pull_request']);
  });

  it('docs/github-action.md embeds both recipes verbatim', () => {
    const doc = read('docs/github-action.md');
    for (const n of ['scriptkitty-analyze', 'scriptkitty-comment']) {
      expect(doc).toContain('```yaml\n' + read(`.github/workflows/examples/${n}.yml`) + '```');
    }
  });

  it('action.yml runs the committed bundle on node24 with the documented inputs and outputs', () => {
    const a = parseYaml(read('action/action.yml')) as { runs: unknown; inputs: Record<string, unknown>; outputs: Record<string, unknown> };
    expect(a.runs).toEqual({ using: 'node24', main: 'dist/index.js' });
    expect(Object.keys(a.inputs)).toEqual(['mode', 'base', 'fail-on', 'deep', 'registry', 'report-path', 'sarif-path', 'github-token', 'pr-number', 'working-directory']);
    expect(Object.keys(a.outputs)).toEqual(['findings', 'high', 'exit-code']);
    expect(existsSync(join(root, 'action/dist/index.js'))).toBe(true);
  });
});
