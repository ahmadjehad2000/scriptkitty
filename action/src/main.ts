/**
 * The scriptkitty GitHub Action (action.yml, bundled to action/dist/index.js).
 *
 * mode: analyze (stage 1, `on: pull_request`): `check --base <base>` from the working directory (the repository
 * root), the JSON report and SARIF written under RUNNER_TEMP, the markdown report appended to the job summary.
 * On a fork pull request this stage runs the fork's own copy of the workflow, so nothing it produces is trusted.
 *
 * mode: comment (stage 2, `on: workflow_run`, the base branch's workflow definition; R86, R89): finds every open
 * pull request of the repository whose head is still the run's head SHA (verified via the API; none → skip, more
 * than MAX_PULLS → `error` status), checks that the checkout is that commit, runs `check --base <base sha>` itself
 * once per distinct base, computes whether the pin file changed, upserts each pull request's marker comment with the
 * result for its own base, and posts ONE `scriptkitty` commit status on the head SHA with the worst verdict
 * (error > failure > success): the merge gate. Any stage-1 artifact is ignored.
 *
 * Inputs come from INPUT_* variables; nothing from the event is interpolated into a shell. Both modes write
 * `exit-code`, `findings` and `high` to GITHUB_OUTPUT. The step fails when the check's exit code is not 0.
 */
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as cli, type Deps } from '../../src/cli.js';
import { UsageError, type Report } from '../../src/core/model.js';
import { parseFailOn } from '../../src/core/policy.js';
import {
  clampMarkdown,
  commentBody,
  GitHubApiError,
  pinFileChanged,
  postCommitStatus,
  resolvePullRequest,
  upsertPrComment,
  MAX_PULLS,
  type ApiOptions,
  type Verdict,
  type VerifiedPull,
} from '../../src/integrations/github.js';
import { renderMarkdown } from '../../src/report/markdown.js';
import { renderSarif } from '../../src/report/sarif.js';
import { sanitizeText } from '../../src/report/sanitize.js';
import { gitHeadSha } from '../../src/util/git.js';

export interface ActionContext {
  env: Record<string, string | undefined>;
  stdout(s: string): void;
  stderr(s: string): void;
  fetch?: typeof fetch;
  /** CLI collaborators (tests inject a registry client without back-off sleeps). */
  deps?: Deps;
}

/** The job summary accepts up to 1 MiB per step. */
const MAX_SUMMARY_CHARS = 1_000_000;

class ActionError extends Error {
  override name = 'ActionError';
}

/** A workflow command (`::notice::`, `::error::`) with its data escaped as @actions/core does. */
function command(ctx: ActionContext, kind: 'notice' | 'error' | 'warning', msg: string): void {
  const data = sanitizeText(msg, 2000).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  ctx.stdout(`::${kind}::${data}\n`);
}

const input = (ctx: ActionContext, name: string): string => (ctx.env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`] ?? '').trim();

async function setOutput(ctx: ActionContext, name: string, value: number): Promise<void> {
  const file = ctx.env['GITHUB_OUTPUT'];
  if (file !== undefined && file !== '') await appendFile(file, `${name}=${value}\n`);
}

async function addSummary(ctx: ActionContext, md: string): Promise<void> {
  const file = ctx.env['GITHUB_STEP_SUMMARY'];
  if (file !== undefined && file !== '') await appendFile(file, clampMarkdown(md, MAX_SUMMARY_CHARS));
}

/** An output file under RUNNER_TEMP; never inside the checkout (R86/Task 13: the checkout is the PR's data). */
function outFile(ctx: ActionContext, cwd: string, name: string, fallback: string): string {
  const temp = ctx.env['RUNNER_TEMP'] || tmpdir();
  const file = path.resolve(temp, input(ctx, name) || fallback);
  const rel = path.relative(cwd, file);
  const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  if (!outside) {
    throw new ActionError(`${name} must be outside the checkout (it is resolved against RUNNER_TEMP)`);
  }
  return file;
}

/** The bare `--fail-on` set. */
const DEFAULT_FAIL_ON = 'changed,new,unverifiable';

/**
 * The `fail-on` list the check runs with. I4 (R104): comment mode posts the merge gate, so an empty input there means
 * the bare default set (fail closed); `none` is the explicit report-only setting. Analyze mode (stage 1, untrusted on
 * a fork) keeps empty as report-only, as the CLI does.
 */
function failOnInput(ctx: ActionContext): string {
  const raw = input(ctx, 'fail-on');
  return raw === '' && (input(ctx, 'mode') || 'analyze') === 'comment' ? DEFAULT_FAIL_ON : raw;
}

/** I3: the `deep` input, `true` or `false` (empty is false); anything else is refused, never read as false. */
function deepInput(ctx: ActionContext): boolean {
  const v = input(ctx, 'deep');
  if (v !== '' && v !== 'true' && v !== 'false') throw new ActionError('deep must be true or false');
  return v === 'true';
}

interface Checked {
  code: number;
  report?: Report;
}

/** `scriptkitty check` in-process: JSON report to `reportFile`, the parsed report handed back. */
async function check(ctx: ActionContext, cwd: string, o: { base?: string; reportFile: string }): Promise<Checked> {
  const argv = ['check', '--format', 'json', '--output', o.reportFile];
  if (o.base !== undefined) argv.push('--base', o.base);
  const failOn = failOnInput(ctx);
  if (failOn !== '') argv.push(`--fail-on=${failOn}`);
  if (deepInput(ctx)) argv.push('--deep');
  const registry = input(ctx, 'registry');
  if (registry !== '') argv.push('--registry', registry);
  let report: Report | undefined;
  const code = await cli(argv, { stdout: ctx.stdout, stderr: ctx.stderr, cwd, env: ctx.env, isTTY: false }, {
    ...ctx.deps,
    onReport: (r) => {
      report = r;
    },
  });
  return report !== undefined && code !== 2 ? { code, report } : { code };
}

async function reportOutputs(ctx: ActionContext, r: Report): Promise<void> {
  await setOutput(ctx, 'findings', r.findings.length);
  await setOutput(ctx, 'high', r.findings.filter((f) => f.severity === 'high').length);
}

async function analyze(ctx: ActionContext, cwd: string): Promise<number> {
  const reportFile = outFile(ctx, cwd, 'report-path', 'scriptkitty-report.json');
  const sarifFile = outFile(ctx, cwd, 'sarif-path', 'scriptkitty.sarif');
  const base = input(ctx, 'base');
  const { code, report } = await check(ctx, cwd, { reportFile, ...(base !== '' ? { base } : {}) });
  await setOutput(ctx, 'exit-code', code);
  if (report === undefined) return 1;
  await reportOutputs(ctx, report);
  await writeFile(sarifFile, renderSarif(report)).catch((e: unknown) => {
    throw new ActionError(`cannot write sarif-path: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
  });
  const pinChanged = base !== '' ? await pinFileChanged(cwd, base) : false;
  await addSummary(ctx, renderMarkdown(report, { pinFileChanged: pinChanged }));
  return code === 0 ? 0 : 1;
}

function verdictFor(ctx: ActionContext, code: number, r: Report): Verdict {
  const raw = failOnInput(ctx);
  const failOn = parseFailOn(raw === '' ? undefined : raw);
  const n = (k: number, what: string): string => `${k} ${what}${k === 1 ? '' : 's'}`;
  if (code === 1) return { state: 'failure', description: `${n(r.findings.filter((f) => failOn.has(f.kind)).length, 'finding')} match fail-on (${raw})` };
  if (code === 3) return { state: 'failure', description: 'analysis incomplete while fail-on is set' };
  if (failOn.size === 0) return { state: 'success', description: `report only (fail-on: ${raw === '' ? 'not set' : raw}): ${n(r.findings.length, 'finding')}` };
  return { state: 'success', description: `no findings match fail-on (${raw})` };
}

/** A commit status description is at most 140 characters. */
const MAX_STATUS = 140;
const PIN_NOTE = '; scriptkitty.lock.json changed';

/** I4: the status description, with the pin-file note kept whole when the rest must be clipped. */
function statusDescription(main: string, pinChanged: boolean): string {
  const tail = pinChanged ? PIN_NOTE : '';
  const room = MAX_STATUS - tail.length;
  const head = sanitizeText(main, Number.MAX_SAFE_INTEGER);
  return `${head.length > room ? `${head.slice(0, room - 3)}...` : head}${tail}`;
}

async function comment(ctx: ActionContext, cwd: string): Promise<number> {
  const token = input(ctx, 'github-token');
  if (token === '') throw new ActionError('comment mode needs the github-token input');
  if (ctx.env['GITHUB_EVENT_NAME'] !== 'workflow_run') {
    throw new ActionError('comment mode runs on a workflow_run event (never pull_request_target)');
  }
  const reportFile = outFile(ctx, cwd, 'report-path', 'scriptkitty-report.json');
  const repo = ctx.env['GITHUB_REPOSITORY'] ?? '';
  const api = ctx.env['GITHUB_API_URL'] || 'https://api.github.com';
  const eventPath = ctx.env['GITHUB_EVENT_PATH'];
  if (eventPath === undefined || eventPath === '') throw new ActionError('GITHUB_EVENT_PATH is not set');
  const event = JSON.parse(await readFile(eventPath, 'utf8')) as unknown;
  const prInput = input(ctx, 'pr-number');
  if (prInput !== '' && !/^[1-9][0-9]{0,9}$/.test(prInput)) throw new ActionError('pr-number must be a pull request number');
  const opts = { api, repo, token, ...(ctx.fetch !== undefined ? { fetch: ctx.fetch } : {}) };

  const res = await resolvePullRequest({ ...opts, event, ...(prInput !== '' ? { prNumber: Number(prInput) } : {}) });
  if (res.kind === 'skip') {
    command(ctx, 'notice', `scriptkitty: skipped, ${res.reason}`);
    return 0;
  }
  const runId = ctx.env['GITHUB_RUN_ID'] ?? '';
  const server = ctx.env['GITHUB_SERVER_URL'] ?? '';
  const targetUrl = /^[0-9]+$/.test(runId) && /^https:\/\/[^\s/]+$/.test(server) ? `${server}/${repo}/actions/runs/${runId}` : undefined;
  const status = (v: Verdict): Promise<void> =>
    postCommitStatus({ ...opts, sha: res.headSha, ...v, ...(targetUrl !== undefined ? { targetUrl } : {}) });
  const fail = async (msg: string, description: string): Promise<number> => {
    ctx.stderr(`error: ${sanitizeText(msg, 1000)}\n`);
    await status({ state: 'error', description }).catch((e: unknown) => apiError(ctx, e));
    return 1;
  };
  if (res.kind === 'too-many') {
    return fail(
      `more than ${MAX_PULLS} open pull requests have head ${res.headSha}; scriptkitty checks at most ${MAX_PULLS}`,
      `more than ${MAX_PULLS} open pull requests share this head commit; scriptkitty checks at most ${MAX_PULLS}`,
    );
  }

  try {
    return await commentVerified(ctx, cwd, { ...opts, headSha: res.headSha, pulls: res.pulls, reportFile, status, fail });
  } catch (e) {
    // the gate must not stay silent: anything unexpected after the pull requests are known posts `error`
    await status({ state: 'error', description: 'scriptkitty failed; see the workflow run' }).catch(() => undefined);
    throw e;
  }
}

/** The result of one base: its exit code, verdict and (unless the analysis failed) report and comment body. */
interface BaseResult {
  baseSha: string;
  baseRef: string;
  code: number;
  verdict: Verdict;
  report?: Report;
  body?: string;
  /** Whether scriptkitty.lock.json differs from this base. */
  pinChanged?: boolean;
}

const SEVERITY_ORDER: Record<string, number> = { error: 3, failure: 2, success: 1, pending: 0 };

/** `name.ext` → `name-<base12>.ext`, one report file per base when several are analysed. */
function perBase(file: string, baseSha: string): string {
  const ext = path.extname(file);
  return `${file.slice(0, file.length - ext.length)}-${baseSha.slice(0, 12)}${ext}`;
}

async function commentVerified(
  ctx: ActionContext,
  cwd: string,
  o: ApiOptions & {
    headSha: string;
    pulls: VerifiedPull[];
    reportFile: string;
    status: (v: Verdict) => Promise<void>;
    fail: (msg: string, description: string) => Promise<number>;
  },
): Promise<number> {
  const head = await gitHeadSha(cwd);
  if (head !== o.headSha) {
    return o.fail(
      `the checkout (${head ?? 'no commit'}) is not the pull request head ${o.headSha}; check out github.event.workflow_run.head_sha`,
      'the checkout is not the pull request head; see the workflow run',
    );
  }
  // R89: one analysis per distinct base; each pull request gets the result for its own base
  const bases = new Map<string, string>();
  for (const p of o.pulls) if (!bases.has(p.baseSha)) bases.set(p.baseSha, p.baseRef);
  const results = new Map<string, BaseResult>();
  for (const [baseSha, baseRef] of bases) {
    const reportFile = bases.size === 1 ? o.reportFile : perBase(o.reportFile, baseSha);
    const { code, report } = await check(ctx, cwd, { base: baseSha, reportFile });
    if (report === undefined) {
      ctx.stderr(`error: scriptkitty could not analyse the pull request against base ${sanitizeText(baseSha)}\n`);
      const verdict: Verdict = { state: 'error', description: 'scriptkitty could not analyse this pull request; see the workflow run' };
      results.set(baseSha, { baseSha, baseRef, code, verdict });
      continue;
    }
    const verdict = verdictFor(ctx, code, report);
    const pinChanged = await pinFileChanged(cwd, baseSha);
    const body = commentBody(report, { pinFileChanged: pinChanged, verdict, headSha: o.headSha, baseSha });
    await addSummary(ctx, body);
    results.set(baseSha, { baseSha, baseRef, code, verdict, report, body, pinChanged });
  }
  // the gate: the worst verdict over all bases (error > failure > success); the first base wins ties
  let worst: BaseResult | undefined;
  for (const r of results.values()) if (worst === undefined || SEVERITY_ORDER[r.verdict.state]! > SEVERITY_ORDER[worst.verdict.state]!) worst = r;
  const decided = worst!;
  await setOutput(ctx, 'exit-code', decided.code);
  if (decided.report !== undefined) await reportOutputs(ctx, decided.report);

  let posted = decided.body !== undefined;
  for (const p of o.pulls) {
    const body = results.get(p.baseSha)!.body;
    if (body === undefined) continue;
    await upsertPrComment({ ...o, pr: p.number, body }).catch((e: unknown) => {
      posted = false;
      apiError(ctx, e);
    });
  }
  // I4: the gate says when the pin file (the one self-approval path left, for CODEOWNERS to review) changed
  const pinChanged = [...results.values()].some((r) => r.pinChanged === true);
  const description = statusDescription(
    bases.size > 1 ? `base ${sanitizeText(decided.baseRef || decided.baseSha.slice(0, 12), 40)}: ${decided.verdict.description}` : decided.verdict.description,
    pinChanged,
  );
  await o.status({ state: decided.verdict.state, description }).catch((e: unknown) => {
    posted = false;
    apiError(ctx, e);
  });
  return posted && decided.code === 0 ? 0 : 1;
}

function apiError(ctx: ActionContext, e: unknown): void {
  if (e instanceof GitHubApiError || e instanceof UsageError) ctx.stderr(`error: ${sanitizeText(e.message, 1000)}\n`);
  else throw e;
}

/** Run the action; returns the process exit code (0 or 1). */
export async function runAction(ctx: ActionContext): Promise<number> {
  try {
    const mode = input(ctx, 'mode') || 'analyze';
    deepInput(ctx);
    const cwd = path.resolve(ctx.env['GITHUB_WORKSPACE'] || process.cwd(), input(ctx, 'working-directory') || '.');
    if (mode === 'analyze') return await analyze(ctx, cwd);
    if (mode === 'comment') return await comment(ctx, cwd);
    throw new ActionError('mode must be analyze or comment');
  } catch (e) {
    if (e instanceof ActionError || e instanceof UsageError || e instanceof GitHubApiError) {
      ctx.stderr(`error: ${sanitizeText(e.message, 1000)}\n`);
    } else if (e instanceof SyntaxError) {
      ctx.stderr('error: the event payload is not valid JSON\n');
    } else {
      ctx.stderr('internal error\n');
      if (ctx.env['SCRIPTKITTY_DEBUG'] === '1') ctx.stderr(`${sanitizeText(e instanceof Error ? (e.stack ?? e.message) : String(e), 4000)}\n`);
    }
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && path.resolve(entry) === fileURLToPath(import.meta.url)) {
  const env = { ...process.env };
  // git subprocesses inherit process.env; the token stays out of it
  delete process.env['INPUT_GITHUB-TOKEN'];
  void runAction({
    env,
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  }).then((code) => {
    process.exitCode = code;
  });
}
