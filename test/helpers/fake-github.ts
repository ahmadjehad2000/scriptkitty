/**
 * An in-memory GitHub REST API behind a `fetch` function: pulls, issue comments (paged) and commit statuses.
 * Records every call; the Authorization header is recorded as present or absent, never by value.
 */
export interface FakePull {
  number: number;
  state: 'open' | 'closed';
  headSha: string;
  baseSha: string;
  /** `owner/repo` the pull request targets. */
  baseRepo: string;
  /** `owner:branch` of the head. */
  headLabel: string;
  /** Base branch name (default `main`). */
  baseRef?: string;
}

export interface FakeComment {
  id: number;
  pr: number;
  body: string;
  login: string;
  type: 'Bot' | 'User';
}

export interface FakeStatus {
  sha: string;
  state: string;
  context: string;
  description: string;
  target_url?: string;
}

export interface FakeCall {
  method: string;
  path: string;
  query: Record<string, string>;
  hasAuth: boolean;
  body?: unknown;
}

export interface FakeGitHub {
  api: string;
  fetch: typeof fetch;
  calls: FakeCall[];
  pulls: FakePull[];
  comments: FakeComment[];
  statuses: FakeStatus[];
  /** Answer every request whose `METHOD path` matches with this status. */
  failWith?: { match: RegExp; status: number };
}

export const FAKE_API = 'https://api.github.kitty-fixture.invalid';

export function fakeGitHub(o: { repo: string; token: string; pulls?: FakePull[]; comments?: FakeComment[] }): FakeGitHub {
  let nextId = 1000;
  const gh: FakeGitHub = {
    api: FAKE_API,
    calls: [],
    pulls: o.pulls ?? [],
    comments: o.comments ?? [],
    statuses: [],
    fetch: undefined as unknown as typeof fetch,
  };
  const json = (status: number, v: unknown): Response =>
    new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const pullJson = (p: FakePull): unknown => ({
    number: p.number,
    state: p.state,
    head: { sha: p.headSha, label: p.headLabel },
    base: { sha: p.baseSha, ref: p.baseRef ?? 'main', repo: { full_name: p.baseRepo } },
  });

  gh.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization');
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const query = Object.fromEntries(url.searchParams);
    gh.calls.push({ method, path: url.pathname, query, hasAuth: auth !== null, ...(body !== undefined ? { body } : {}) });
    if (`${url.origin}` !== FAKE_API) return json(404, { message: 'wrong host' });
    if (auth !== `Bearer ${o.token}`) return json(401, { message: 'Bad credentials' });
    if (gh.failWith !== undefined && gh.failWith.match.test(`${method} ${url.pathname}`)) {
      return json(gh.failWith.status, { message: 'failure requested by the test' });
    }
    const pre = `/repos/${o.repo}`;
    if (!url.pathname.startsWith(`${pre}/`)) return json(404, { message: 'Not Found' });
    const rest = url.pathname.slice(pre.length);
    const page = Number(query['page'] ?? '1');
    const perPage = Number(query['per_page'] ?? '30');
    const paged = <T>(all: T[]): T[] => all.slice((page - 1) * perPage, page * perPage);

    let m: RegExpExecArray | null;
    if (method === 'GET' && rest === '/pulls') {
      const head = query['head'];
      const open = gh.pulls.filter((p) => p.state === (query['state'] ?? 'open') && (head === undefined || p.headLabel === head));
      return json(200, paged(open).map(pullJson));
    }
    if (method === 'GET' && (m = /^\/pulls\/(\d+)$/.exec(rest)) !== null) {
      const p = gh.pulls.find((x) => x.number === Number(m![1]));
      return p === undefined ? json(404, { message: 'Not Found' }) : json(200, pullJson(p));
    }
    if (method === 'GET' && (m = /^\/issues\/(\d+)\/comments$/.exec(rest)) !== null) {
      const pr = Number(m[1]);
      const all = gh.comments.filter((c) => c.pr === pr);
      return json(
        200,
        paged(all).map((c) => ({ id: c.id, body: c.body, user: { login: c.login, type: c.type } })),
      );
    }
    if (method === 'POST' && (m = /^\/issues\/(\d+)\/comments$/.exec(rest)) !== null) {
      const c: FakeComment = { id: nextId++, pr: Number(m[1]), body: (body as { body: string }).body, login: 'github-actions[bot]', type: 'Bot' };
      gh.comments.push(c);
      return json(201, { id: c.id });
    }
    if (method === 'PATCH' && (m = /^\/issues\/comments\/(\d+)$/.exec(rest)) !== null) {
      const c = gh.comments.find((x) => x.id === Number(m![1]));
      if (c === undefined) return json(404, { message: 'Not Found' });
      if (c.login !== 'github-actions[bot]') return json(403, { message: 'Resource not accessible by integration' });
      c.body = (body as { body: string }).body;
      return json(200, { id: c.id });
    }
    if (method === 'POST' && (m = /^\/statuses\/([0-9a-f]{40})$/.exec(rest)) !== null) {
      const b = body as Omit<FakeStatus, 'sha'>;
      gh.statuses.push({ sha: m[1]!, ...b });
      return json(201, {});
    }
    return json(404, { message: 'Not Found' });
  }) as typeof fetch;
  return gh;
}
