/**
 * An in-memory GitLab REST API (v4) behind a `fetch` function: `GET /user` and merge request notes (paged).
 * Records every call; the PRIVATE-TOKEN header is recorded as present or absent, never by value.
 */
export interface FakeNote {
  id: number;
  body: string;
  authorId: number;
  system?: boolean;
}

export interface FakeGitLabCall {
  method: string;
  origin: string;
  path: string;
  query: Record<string, string>;
  hasToken: boolean;
  redirect: RequestRedirect | undefined;
  body?: unknown;
}

export type Paging = 'x-next-page' | 'link' | 'none';

export interface FakeGitLab {
  api: string;
  fetch: typeof fetch;
  calls: FakeGitLabCall[];
  notes: FakeNote[];
  /** Answer every request whose `METHOD path` matches with this status. */
  failWith?: { match: RegExp; status: number };
  /** Answer every page of the notes listing with one filler note and a next page (for the page cap). */
  endless?: boolean;
  /** Override the `Link` next URL (to test a link that leaves the API origin). */
  nextLink?: string;
}

export const FAKE_GITLAB_API = 'https://gitlab.kitty-fixture.invalid/api/v4';
export const SELF_ID = 42;

export function fakeGitLab(o: { token: string; projectId?: string; mrIid?: number; notes?: FakeNote[]; paging?: Paging }): FakeGitLab {
  const projectId = o.projectId ?? '1234';
  const mrIid = o.mrIid ?? 7;
  const paging = o.paging ?? 'x-next-page';
  const apiUrl = new URL(FAKE_GITLAB_API);
  let nextId = 9000;
  const gl: FakeGitLab = { api: FAKE_GITLAB_API, calls: [], notes: o.notes ?? [], fetch: undefined as unknown as typeof fetch };
  const json = (status: number, v: unknown, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });

  gl.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const token = headers.get('private-token');
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const query = Object.fromEntries(url.searchParams);
    gl.calls.push({
      method,
      origin: url.origin,
      path: url.pathname,
      query,
      hasToken: token !== null,
      redirect: init?.redirect,
      ...(body !== undefined ? { body } : {}),
    });
    if (url.origin !== apiUrl.origin || !url.pathname.startsWith(`${apiUrl.pathname}/`)) return json(404, { message: 'wrong host' });
    if (token !== o.token) return json(401, { message: '401 Unauthorized' });
    if (gl.failWith !== undefined && gl.failWith.match.test(`${method} ${url.pathname}`)) {
      return json(gl.failWith.status, { message: 'failure requested by the test' });
    }
    const rest = url.pathname.slice(apiUrl.pathname.length);
    if (method === 'GET' && rest === '/user') return json(200, { id: SELF_ID, username: 'project_1234_bot_kitty' });

    const pre = `/projects/${projectId}/merge_requests/${mrIid}/notes`;
    if (method === 'GET' && rest === pre) {
      const page = Number(query['page'] ?? '1');
      const perPage = Number(query['per_page'] ?? '20');
      const items = gl.endless === true ? [{ id: page, body: 'filler', authorId: 5 }] : gl.notes.slice((page - 1) * perPage, page * perPage);
      const more = gl.endless === true || page * perPage < gl.notes.length;
      const h: Record<string, string> = {};
      if (paging === 'x-next-page') h['x-next-page'] = more ? String(page + 1) : '';
      if (paging === 'link' && more) {
        const next = new URL(url);
        next.searchParams.set('page', String(page + 1));
        h['link'] = `<${gl.nextLink ?? next.href}>; rel="next", <${url.href}>; rel="first"`;
      }
      return json(
        200,
        items.map((n) => ({ id: n.id, body: n.body, system: n.system === true, author: { id: n.authorId, username: `user${n.authorId}` } })),
        h,
      );
    }
    if (method === 'POST' && rest === pre) {
      const n: FakeNote = { id: nextId++, body: (body as { body: string }).body, authorId: SELF_ID };
      gl.notes.push(n);
      return json(201, { id: n.id });
    }
    let m: RegExpExecArray | null;
    if (method === 'PUT' && (m = new RegExp(`^${pre}/(\\d+)$`).exec(rest)) !== null) {
      const n = gl.notes.find((x) => x.id === Number(m![1]));
      if (n === undefined) return json(404, { message: '404 Not found' });
      if (n.authorId !== SELF_ID) return json(403, { message: '403 Forbidden' });
      n.body = (body as { body: string }).body;
      return json(200, { id: n.id });
    }
    return json(404, { message: '404 Not found' });
  }) as typeof fetch;
  return gl;
}
