/**
 * GitLab integration: the optional merge request note posted by `scriptkitty gitlab-note` from the CI template
 * (ci/gitlab/scriptkitty.gitlab-ci.yml). The Code Quality report is the default output and needs no token.
 *
 * R93: GitLab runs quick actions (`/approve`, `/merge`, …) from any note line that starts with one, with the
 * token user's role, and expands references (`@user`, `#1`, `!1`, `~label`, `%m`, `&1`, `$`-math, `[[wiki]]`).
 * The note body comes from the GitLab flavour of the markdown renderer: every line starts with fixed text and every
 * attacker-controlled string sits in a code span.
 *
 * R94: only a note that starts with the marker AND was written by the token's own user (`GET /user`) is updated;
 * a PUT answered 403/404 falls back to POST. The `PRIVATE-TOKEN` header goes only to the API's own origin and path
 * (redirects are refused, a paging link elsewhere is an error), and no error message carries the token.
 */
import { UsageError, type Report } from '../core/model.js';
import { renderMarkdown } from '../report/markdown.js';
import { sanitizeText } from '../report/sanitize.js';
import { clampMarkdown, COMMENT_MARKER } from './github.js';

export const NOTE_MARKER = COMMENT_MARKER;
/** GitLab accepts notes up to 1,000,000 characters; a longer list is unreadable, the JSON report has it all. */
export const MAX_NOTE_CHARS = 100_000;

const PER_PAGE = 100;
/** Bound on the paged notes listing (10,000 notes). */
const MAX_PAGES = 100;
const TIMEOUT_MS = 30_000;
/** Printable ASCII without spaces: what a header value may hold (and GitLab tokens are). */
const TOKEN_RE = /^[\x21-\x7e]+$/;

export class GitLabApiError extends Error {
  override name = 'GitLabApiError';
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface NoteOptions {
  /** REST API v4 base URL (CI_API_V4_URL). */
  api: string;
  /** Numeric project id (CI_PROJECT_ID). */
  projectId: string;
  /** Merge request iid (CI_MERGE_REQUEST_IID). */
  mrIid: number;
  token: string;
  body: string;
  fetch?: typeof fetch;
}

type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;

interface Ctx {
  origin: string;
  /** The API path without a trailing slash (`/api/v4`). */
  basePath: string;
  token: string;
  fetch: typeof fetch;
}

/** Validated base URL; messages never echo the URL (it could carry credentials) or the token. */
function context(o: NoteOptions): Ctx {
  if (!TOKEN_RE.test(o.token)) throw new UsageError('SCRIPTKITTY_GITLAB_TOKEN is empty or contains characters a header cannot hold');
  let base: URL;
  try {
    base = new URL(o.api);
  } catch {
    throw new UsageError('invalid GitLab API URL (CI_API_V4_URL)');
  }
  if ((base.protocol !== 'https:' && base.protocol !== 'http:') || base.username !== '' || base.password !== '' || base.search !== '' || base.hash !== '') {
    throw new UsageError('invalid GitLab API URL (CI_API_V4_URL): expected http(s)://host/api/v4 without credentials or query');
  }
  if (!/^[1-9][0-9]{0,18}$/.test(o.projectId)) throw new UsageError('invalid GitLab project id (CI_PROJECT_ID)');
  if (!isId(o.mrIid)) throw new UsageError('invalid merge request iid (CI_MERGE_REQUEST_IID)');
  return { origin: base.origin, basePath: base.pathname.replace(/\/+$/, ''), token: o.token, fetch: o.fetch ?? fetch };
}

const apiUrl = (c: Ctx, path: string): URL => new URL(`${c.origin}${c.basePath}${path}`);
const insideApi = (c: Ctx, u: URL): boolean => u.origin === c.origin && u.pathname.startsWith(`${c.basePath}/`);

async function request(c: Ctx, method: string, route: string, url: URL, body?: unknown): Promise<{ data: unknown; headers: Headers }> {
  if (!insideApi(c, url)) throw new GitLabApiError(`GitLab API ${method} ${route}: refusing a URL outside the API`, 0);
  let res: Response;
  try {
    res = await c.fetch(url, {
      method,
      headers: {
        accept: 'application/json',
        'private-token': c.token,
        'user-agent': 'scriptkitty',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      // A redirect would carry PRIVATE-TOKEN to wherever it points (only Authorization is stripped cross-origin).
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new GitLabApiError(`GitLab API ${method} ${route} failed: ${e instanceof Error ? sanitizeText(e.name, 60) : 'network error'}`, 0);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new GitLabApiError(`GitLab API ${method} ${route} failed: HTTP ${res.status}`, res.status);
  }
  const text = await res.text();
  if (text === '') return { data: undefined, headers: res.headers };
  try {
    return { data: JSON.parse(text) as unknown, headers: res.headers };
  } catch {
    throw new GitLabApiError(`GitLab API ${method} ${route} returned invalid JSON`, res.status);
  }
}

/** The next page from `x-next-page` (preferred) or a `Link: <…>; rel="next"` header; undefined on the last page. */
function nextPage(c: Ctx, route: string, current: URL, headers: Headers): URL | undefined {
  const xNext = headers.get('x-next-page');
  if (xNext !== null) {
    if (xNext.trim() === '') return undefined;
    if (!/^[1-9][0-9]{0,6}$/.test(xNext.trim())) throw new GitLabApiError(`GitLab API GET ${route} returned an invalid x-next-page header`, 200);
    const u = new URL(current);
    u.searchParams.set('page', xNext.trim());
    return u;
  }
  const link = headers.get('link');
  if (link === null) return undefined;
  for (const part of link.split(',')) {
    const m = /^\s*<([^>]*)>\s*;(.*)$/.exec(part);
    if (m === null || !/(?:^|;)\s*rel="?next"?\s*(?:;|$)/.test(m[2]!)) continue;
    let u: URL;
    try {
      u = new URL(m[1]!, current);
    } catch {
      throw new GitLabApiError(`GitLab API GET ${route} returned an invalid next-page link`, 200);
    }
    if (!insideApi(c, u) || u.pathname !== current.pathname) {
      throw new GitLabApiError(`GitLab API GET ${route} returned a next-page link outside the listing`, 200);
    }
    return u;
  }
  return undefined;
}

/** The first item of the paged listing (bounded by MAX_PAGES) that `stop` accepts. */
async function findPaged(c: Ctx, route: string, first: URL, stop: (x: unknown) => boolean): Promise<unknown> {
  let url: URL | undefined = first;
  for (let page = 1; page <= MAX_PAGES && url !== undefined; page++) {
    const { data, headers } = await request(c, 'GET', route, url);
    if (!Array.isArray(data)) throw new GitLabApiError(`GitLab API GET ${route} returned a non-list`, 200);
    const hit = data.find(stop);
    if (hit !== undefined) return hit;
    if (data.length === 0) return undefined;
    url = nextPage(c, route, url, headers);
  }
  return undefined;
}

/**
 * Create or update the merge request's scriptkitty note: the first non-system note whose body starts with the
 * marker and whose author is the token's own user. A marker note anyone else wrote is left alone.
 */
export async function upsertMrNote(o: NoteOptions): Promise<'created' | 'updated'> {
  const c = context(o);
  const me = (await request(c, 'GET', 'current user', apiUrl(c, '/user'))).data;
  const myId = isObj(me) ? me['id'] : undefined;
  if (!isId(myId)) throw new GitLabApiError('GitLab API GET current user returned no user id', 200);

  const notesPath = `/projects/${o.projectId}/merge_requests/${o.mrIid}/notes`;
  const list = apiUrl(c, notesPath);
  for (const [k, v] of Object.entries({ sort: 'asc', order_by: 'created_at', per_page: String(PER_PAGE), page: '1' })) list.searchParams.set(k, v);
  const ours = (n: unknown): boolean =>
    isObj(n) &&
    n['system'] !== true &&
    isId(n['id']) &&
    typeof n['body'] === 'string' &&
    n['body'].startsWith(NOTE_MARKER) &&
    isObj(n['author']) &&
    n['author']['id'] === myId;
  const found = await findPaged(c, 'list notes', list, ours);
  if (isObj(found) && isId(found['id'])) {
    try {
      await request(c, 'PUT', 'update note', apiUrl(c, `${notesPath}/${found['id']}`), { body: o.body });
      return 'updated';
    } catch (e) {
      // The note was deleted, or the token lost the right to edit it: post a new one.
      if (!(e instanceof GitLabApiError) || (e.status !== 403 && e.status !== 404)) throw e;
    }
  }
  await request(c, 'POST', 'create note', apiUrl(c, notesPath), { body: o.body });
  return 'created';
}

/** The merge request note: the report in GitLab-flavoured markdown (R93), clamped to MAX_NOTE_CHARS. */
export function mrNoteBody(r: Report, o: { pinFileChanged?: boolean }): string {
  const md = renderMarkdown(r, { flavor: 'gitlab', ...(o.pinFileChanged !== undefined ? { pinFileChanged: o.pinFileChanged } : {}) });
  return clampMarkdown(md, MAX_NOTE_CHARS);
}
