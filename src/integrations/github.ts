/**
 * GitHub integration for the Action's comment stage (R86): the stage that runs on `workflow_run` with the base
 * branch's workflow definition, analyses the pull request head itself and posts the verdict. Nothing here trusts
 * the stage-1 (`pull_request`) run: a fork runs its own copy of that workflow, so its artifact and its check
 * status can be forged. From the `workflow_run` payload only the head commit SHA and the pull request's identity
 * are taken, and both are verified against the REST API.
 *
 * Every string that reaches the comment goes through the markdown renderer (sanitized per R29/R40, mentions,
 * comments, links and HTML neutralized); API error messages never include the token or a response body.
 */
import { PIN_FILENAME } from '../core/pins.js';
import { UsageError, type Report } from '../core/model.js';
import { renderMarkdown } from '../report/markdown.js';
import { codeSpan, escapeMd, sanitizeText } from '../report/sanitize.js';
import { fsReader } from '../util/fsread.js';
import { gitReader } from '../util/git.js';

export const COMMENT_MARKER = '<!-- scriptkitty -->';
/** The commit status context branch protection requires. */
export const STATUS_CONTEXT = 'scriptkitty';
/** GitHub rejects comments over 65,536 characters; keep a margin. */
export const MAX_COMMENT_CHARS = 65_000;

const OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PER_PAGE = 100;
/** Bound on paged listings (10,000 items). */
const MAX_PAGES = 100;
const TIMEOUT_MS = 30_000;

export class GitHubApiError extends Error {
  override name = 'GitHubApiError';
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface ApiOptions {
  /** REST API base URL (GITHUB_API_URL). */
  api: string;
  /** `owner/repo` (GITHUB_REPOSITORY). */
  repo: string;
  token: string;
  fetch?: typeof fetch;
}

type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);

async function request(o: ApiOptions, method: string, route: string, path: string, query?: Record<string, string>, body?: unknown): Promise<unknown> {
  if (!REPO_RE.test(o.repo)) throw new UsageError(`invalid repository ${JSON.stringify(sanitizeText(o.repo, 100))}`);
  const url = new URL(`${o.api.replace(/\/+$/, '')}/repos/${o.repo}${path}`);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  const doFetch = o.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${o.token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'scriptkitty',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new GitHubApiError(`GitHub API ${method} ${route} failed: ${e instanceof Error ? sanitizeText(e.name, 60) : 'network error'}`, 0);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new GitHubApiError(`GitHub API ${method} ${route} failed: HTTP ${res.status}`, res.status);
  }
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new GitHubApiError(`GitHub API ${method} ${route} returned invalid JSON`, res.status);
  }
}

/** All pages of a listing (`per_page=100`), stopping at the first short page or when `stop` finds an item. */
async function findPaged(o: ApiOptions, route: string, path: string, query: Record<string, string>, stop: (x: unknown) => boolean): Promise<unknown | undefined> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const items = await request(o, 'GET', route, path, { ...query, per_page: String(PER_PAGE), page: String(page) });
    if (!Array.isArray(items)) throw new GitHubApiError(`GitHub API GET ${route} returned a non-list`, 200);
    const hit = items.find(stop);
    if (hit !== undefined) return hit;
    if (items.length < PER_PAGE) return undefined;
  }
  return undefined;
}

/** Every item of all pages (bounded by MAX_PAGES) that `keep` accepts. */
async function collectPaged(o: ApiOptions, route: string, path: string, query: Record<string, string>, keep: (x: unknown) => boolean): Promise<unknown[]> {
  const out: unknown[] = [];
  await findPaged(o, route, path, query, (x) => {
    if (keep(x)) out.push(x);
    return false;
  });
  return out;
}

/**
 * Create or update the pull request's scriptkitty comment: the first comment whose body starts with the marker and
 * that a bot (the workflow's GITHUB_TOKEN identity) wrote. A marker comment written by a user is left alone.
 */
export async function upsertPrComment(o: ApiOptions & { pr: number; body: string }): Promise<'created' | 'updated'> {
  const ours = (c: unknown): boolean =>
    isObj(c) && typeof c['body'] === 'string' && c['body'].startsWith(COMMENT_MARKER) && isObj(c['user']) && c['user']['type'] === 'Bot';
  const found = await findPaged(o, 'list comments', `/issues/${o.pr}/comments`, {}, ours);
  const id = isObj(found) ? found['id'] : undefined;
  if (typeof id === 'number' && Number.isSafeInteger(id)) {
    await request(o, 'PATCH', 'update comment', `/issues/comments/${id}`, undefined, { body: o.body });
    return 'updated';
  }
  await request(o, 'POST', 'create comment', `/issues/${o.pr}/comments`, undefined, { body: o.body });
  return 'created';
}

export type StatusState = 'success' | 'failure' | 'error' | 'pending';

/** Post the commit status branch protection requires (context `scriptkitty`) on `sha`. */
export async function postCommitStatus(
  o: ApiOptions & { sha: string; state: StatusState; description: string; targetUrl?: string; context?: string },
): Promise<void> {
  if (!OID_RE.test(o.sha)) throw new UsageError('invalid commit sha for the status');
  await request(o, 'POST', 'create status', `/statuses/${o.sha}`, undefined, {
    state: o.state,
    context: o.context ?? STATUS_CONTEXT,
    description: sanitizeText(o.description, 140),
    ...(o.targetUrl !== undefined ? { target_url: o.targetUrl } : {}),
  });
}

/** At most this many pull requests sharing one head commit are analysed; more → an `error` status. */
export const MAX_PULLS = 10;

export interface VerifiedPull {
  number: number;
  baseSha: string;
  /** The base branch name (data from the API; sanitize before display). */
  baseRef: string;
}

export type PrResolution =
  | { kind: 'ok'; headSha: string; pulls: VerifiedPull[] }
  | { kind: 'too-many'; headSha: string }
  | { kind: 'skip'; reason: string };

const posInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;

/**
 * Every open pull request in `repo` whose head is the run's head SHA, each verified via the API (R89). A commit
 * status belongs to the commit, not to one pull request, so all pull requests sharing the head are found and the
 * caller analyses each distinct base. Candidates, deduplicated: the `prNumber` input, the payload's `pull_requests`
 * (same-repository branches; GitHub leaves it empty for forks), and every open pull request of the repository
 * whose head SHA is the run's (this also finds the same commit pushed from other forks or branches). A candidate is
 * verified when it is open, targets `repo`, and its head is still the run's head SHA; one whose head moved is passed
 * over. The "updated since" skip is returned only when no candidate verifies. Stops at MAX_PULLS + 1 verified.
 */
export async function resolvePullRequest(o: ApiOptions & { event: unknown; prNumber?: number }): Promise<PrResolution> {
  const run = isObj(o.event) ? o.event['workflow_run'] : undefined;
  if (!isObj(run)) throw new UsageError('comment mode needs a workflow_run event (on: workflow_run)');
  if (run['event'] !== 'pull_request') {
    return { kind: 'skip', reason: `the analyze run was triggered by ${sanitizeText(String(run['event']), 40)}, not by a pull request` };
  }
  const headSha = run['head_sha'];
  if (typeof headSha !== 'string' || !OID_RE.test(headSha)) throw new UsageError('workflow_run.head_sha is not a commit SHA');

  const candidates = new Set<number>();
  if (o.prNumber !== undefined) candidates.add(o.prNumber);
  const prs = Array.isArray(run['pull_requests']) ? run['pull_requests'] : [];
  for (const p of prs) if (isObj(p) && posInt(p['number'])) candidates.add(p['number']);
  const hits = await collectPaged(o, 'list pulls', '/pulls', { state: 'open' }, (p) => isObj(p) && isObj(p['head']) && p['head']['sha'] === headSha);
  for (const h of hits) if (isObj(h) && posInt(h['number'])) candidates.add(h['number']);

  const pulls: VerifiedPull[] = [];
  let moved: string | undefined;
  for (const n of [...candidates].sort((a, b) => a - b)) {
    const pr = await request(o, 'GET', 'get pull', `/pulls/${n}`);
    if (!isObj(pr) || !isObj(pr['head']) || !isObj(pr['base'])) throw new GitHubApiError('GitHub API GET get pull returned an unexpected body', 200);
    const baseRepo = isObj(pr['base']['repo']) ? pr['base']['repo']['full_name'] : undefined;
    if (typeof baseRepo !== 'string' || baseRepo.toLowerCase() !== o.repo.toLowerCase()) continue;
    if (pr['state'] !== 'open') continue;
    const prHead = pr['head']['sha'];
    if (prHead !== headSha) {
      const now = typeof prHead === 'string' && OID_RE.test(prHead) ? ` (its head is now ${prHead.slice(0, 12)})` : '';
      moved ??= `pull request #${n} was updated since this run${now}; the run for the new head checks it`;
      continue;
    }
    const baseSha = pr['base']['sha'];
    const baseRef = pr['base']['ref'];
    if (typeof baseSha !== 'string' || !OID_RE.test(baseSha)) throw new GitHubApiError('GitHub API GET get pull returned no base SHA', 200);
    pulls.push({ number: n, baseSha, baseRef: typeof baseRef === 'string' ? baseRef : '' });
    if (pulls.length > MAX_PULLS) return { kind: 'too-many', headSha };
  }
  if (pulls.length > 0) return { kind: 'ok', headSha, pulls };
  return { kind: 'skip', reason: moved ?? `no open pull request in ${o.repo} has head ${headSha.slice(0, 12)}` };
}

/**
 * Whether the pin file differs between the base ref (git) and the head working tree: computed here, never read
 * from a report or artifact (an analyze artifact is attacker-influenced).
 */
export async function pinFileChanged(cwd: string, base: string): Promise<boolean> {
  const [before, after] = await Promise.all([gitReader(cwd, base).read(PIN_FILENAME), fsReader(cwd)(PIN_FILENAME)]);
  return before !== after;
}

/**
 * Markdown cut at a line boundary to at most `max` characters, with a note naming how many finding lines
 * (`- ` lines) were dropped. Each finding is one line, so a cut never splits a code span.
 */
export function clampMarkdown(md: string, max: number, reserve = 0): string {
  const budget = max - reserve;
  if (md.length <= budget) return md;
  const lines = md.split('\n');
  const note = (n: number): string => `\n_… ${n} more findings not shown (size limit); the JSON report has the full list._\n`;
  let kept = '';
  let i = 0;
  for (; i < lines.length; i++) {
    const next = kept + lines[i] + '\n';
    if (next.length + note(lines.length).length > budget) break;
    kept = next;
  }
  const dropped = lines.slice(i).filter((l) => l.startsWith('- ')).length;
  return kept + note(dropped);
}

export interface Verdict {
  state: StatusState;
  description: string;
}

/** The pull request comment: the report (with the pin-file warning on top when it changed) and the verdict. */
export function commentBody(r: Report, o: { pinFileChanged: boolean; verdict: Verdict; headSha: string; baseSha: string }): string {
  const short = (s: string): string => codeSpan(s.slice(0, 12));
  const footer = [
    '',
    `**scriptkitty status: ${escapeMd(o.verdict.state)}** — ${escapeMd(o.verdict.description)}`,
    '',
    `Checked ${short(o.headSha)} against base ${short(o.baseSha)} by the scriptkitty comment workflow. Only its \`${STATUS_CONTEXT}\` commit status is a merge gate; the analyze workflow's check is not.`,
    '',
  ].join('\n');
  return clampMarkdown(renderMarkdown(r, { pinFileChanged: o.pinFileChanged }), MAX_COMMENT_CHARS, footer.length) + footer;
}
