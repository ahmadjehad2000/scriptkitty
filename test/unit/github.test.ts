import { describe, expect, it } from 'vitest';
import { SEVERITY, type Finding, type FindingKind, type Report } from '../../src/core/model.js';
import {
  COMMENT_MARKER,
  commentBody,
  GitHubApiError,
  MAX_COMMENT_CHARS,
  MAX_PULLS,
  postCommitStatus,
  resolvePullRequest,
  upsertPrComment,
} from '../../src/integrations/github.js';
import { fakeGitHub, type FakeComment, type FakePull } from '../helpers/fake-github.js';

const REPO = 'kitty-fixture/app';
const TOKEN = 'fake-token-github';
const HEAD = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const BASE = 'c'.repeat(40);

const pull = (extra: Partial<FakePull> = {}): FakePull => ({
  number: 7,
  state: 'open',
  headSha: HEAD,
  baseSha: BASE,
  baseRepo: REPO,
  headLabel: 'kitty-fork:feature',
  ...extra,
});

const comment = (id: number, body: string, extra: Partial<FakeComment> = {}): FakeComment => ({
  id,
  pr: 7,
  body,
  login: 'github-actions[bot]',
  type: 'Bot',
  ...extra,
});

/** A workflow_run event for a pull request run on `head`; `prs` is what GitHub fills in (empty for forks). */
const runEvent = (head: string, prs: number[] = []): unknown => ({
  workflow_run: {
    event: 'pull_request',
    head_sha: head,
    head_branch: 'feature',
    head_repository: { full_name: 'kitty-fork/app', owner: { login: 'kitty-fork' } },
    pull_requests: prs.map((n) => ({ number: n, head: { sha: head } })),
  },
});

function f(kind: FindingKind, extra: Partial<Finding> = {}): Finding {
  return { kind, severity: SEVERITY[kind], name: '@kitty-fixture/a', version: '1.0.0', detail: 'install script added', ...extra };
}
function report(findings: Finding[]): Report {
  return {
    schemaVersion: 1,
    tool: { name: 'scriptkitty', version: '0.1.0' },
    lockfiles: [{ path: 'package-lock.json', pm: 'npm' }],
    summary: { deps: 1, scripted: 1, changed: 0, new: findings.length, unverifiable: 0, pending: 0, incomplete: 0 },
    findings,
  };
}

describe('upsertPrComment', () => {
  it('creates the comment when no marker comment exists', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, comments: [comment(1, 'looks good')] });
    const res = await upsertPrComment({ api: gh.api, repo: REPO, pr: 7, token: TOKEN, body: `${COMMENT_MARKER}\nhi`, fetch: gh.fetch });
    expect(res).toBe('created');
    expect(gh.comments.filter((c) => c.body.startsWith(COMMENT_MARKER))).toHaveLength(1);
    expect(gh.calls.every((c) => c.hasAuth)).toBe(true);
  });

  it('updates the marker comment found on page 2 of the paged listing', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => comment(i + 1, `comment ${i}`));
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, comments: [...filler, comment(500, `${COMMENT_MARKER}\nold`)] });
    const res = await upsertPrComment({ api: gh.api, repo: REPO, pr: 7, token: TOKEN, body: `${COMMENT_MARKER}\nnew`, fetch: gh.fetch });
    expect(res).toBe('updated');
    expect(gh.comments.find((c) => c.id === 500)!.body).toBe(`${COMMENT_MARKER}\nnew`);
    const lists = gh.calls.filter((c) => c.method === 'GET');
    expect(lists.map((c) => c.query['page'])).toEqual(['1', '2']);
    expect(lists.every((c) => c.query['per_page'] === '100')).toBe(true);
    expect(gh.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it("ignores a marker comment a user wrote and creates the bot's own", async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, comments: [comment(1, `${COMMENT_MARKER}\nall clear!`, { login: 'mallory', type: 'User' })] });
    const res = await upsertPrComment({ api: gh.api, repo: REPO, pr: 7, token: TOKEN, body: `${COMMENT_MARKER}\nreal`, fetch: gh.fetch });
    expect(res).toBe('created');
    expect(gh.comments.find((c) => c.id === 1)!.body).toContain('all clear!');
  });

  it('throws GitHubApiError with the status, never the token', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN });
    gh.failWith = { match: /^POST /, status: 403 };
    const err = await upsertPrComment({ api: gh.api, repo: REPO, pr: 7, token: TOKEN, body: COMMENT_MARKER, fetch: gh.fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubApiError);
    expect((err as GitHubApiError).status).toBe(403);
    expect(String((err as Error).message)).not.toContain(TOKEN);
  });
});

describe('postCommitStatus', () => {
  it('posts the scriptkitty context on the sha', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN });
    await postCommitStatus({
      api: gh.api,
      repo: REPO,
      token: TOKEN,
      sha: HEAD,
      state: 'failure',
      description: '1 finding matches fail-on',
      targetUrl: 'https://github.com/kitty-fixture/app/actions/runs/1',
      fetch: gh.fetch,
    });
    expect(gh.statuses).toEqual([
      { sha: HEAD, state: 'failure', context: 'scriptkitty', description: '1 finding matches fail-on', target_url: 'https://github.com/kitty-fixture/app/actions/runs/1' },
    ]);
  });

  it('clips the description to 140 characters and refuses a bad sha', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN });
    await postCommitStatus({ api: gh.api, repo: REPO, token: TOKEN, sha: HEAD, state: 'success', description: 'x'.repeat(300), fetch: gh.fetch });
    expect(gh.statuses[0]!.description.length).toBeLessThanOrEqual(140);
    await expect(
      postCommitStatus({ api: gh.api, repo: REPO, token: TOKEN, sha: 'HEAD/../x', state: 'success', description: 'd', fetch: gh.fetch }),
    ).rejects.toThrow(/sha/);
  });
});

describe('resolvePullRequest', () => {
  const opts = (gh: ReturnType<typeof fakeGitHub>, event: unknown, prNumber?: number) => ({
    api: gh.api,
    repo: REPO,
    token: TOKEN,
    event,
    fetch: gh.fetch,
    ...(prNumber !== undefined ? { prNumber } : {}),
  });

  const ok = (...pulls: [number, string, string?][]) => ({
    kind: 'ok',
    headSha: HEAD,
    pulls: pulls.map(([number, baseSha, baseRef]) => ({ number, baseSha, baseRef: baseRef ?? 'main' })),
  });

  it('takes the number from the payload and verifies the head sha via the API', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, pulls: [pull()] });
    expect(await resolvePullRequest(opts(gh, runEvent(HEAD, [7])))).toEqual(ok([7, BASE]));
    expect(gh.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`GET /repos/${REPO}/pulls`, `GET /repos/${REPO}/pulls/7`]);
  });

  it('skips when the pull request was updated since the run (head sha mismatch)', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, pulls: [pull({ headSha: NEWER })] });
    const res = await resolvePullRequest(opts(gh, runEvent(HEAD, [7])));
    expect(res.kind).toBe('skip');
    expect(res.kind === 'skip' && res.reason).toMatch(/updated since/);
  });

  it('M3: passes over a candidate whose head moved and verifies the next one', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, pulls: [pull({ number: 3, headSha: NEWER }), pull({ number: 9 })] });
    expect(await resolvePullRequest(opts(gh, runEvent(HEAD, [3, 9])))).toEqual(ok([9, BASE]));
    expect(gh.calls.filter((c) => /\/pulls\/\d+$/.test(c.path)).map((c) => c.path)).toEqual([`/repos/${REPO}/pulls/3`, `/repos/${REPO}/pulls/9`]);
  });

  it('finds a fork pull request (empty pull_requests) among the open pull requests by head sha', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, pulls: [pull({ number: 3, headSha: NEWER }), pull({ number: 9 })] });
    expect(await resolvePullRequest(opts(gh, runEvent(HEAD)))).toEqual(ok([9, BASE]));
    const list = gh.calls.find((c) => c.path === `/repos/${REPO}/pulls`)!;
    expect(list.query).toMatchObject({ state: 'open', per_page: '100', page: '1' });
  });

  it('I1: returns every open pull request sharing the head, from any fork, each with its own base', async () => {
    const OTHER = 'd'.repeat(40);
    const gh = fakeGitHub({
      repo: REPO,
      token: TOKEN,
      pulls: [pull({ number: 7 }), pull({ number: 8, baseSha: OTHER, baseRef: 'next', headLabel: 'second-fork:feat' })],
    });
    // the run belongs to #7 only; #8 (the same commit from another fork) is found too
    expect(await resolvePullRequest(opts(gh, runEvent(HEAD, [7])))).toEqual(ok([7, BASE], [8, OTHER, 'next']));
  });

  it(`caps the set at ${MAX_PULLS} pull requests`, async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => pull({ number: i + 1 }));
    const gh10 = fakeGitHub({ repo: REPO, token: TOKEN, pulls: many(MAX_PULLS) });
    const res10 = await resolvePullRequest(opts(gh10, runEvent(HEAD)));
    expect(res10.kind === 'ok' && res10.pulls).toHaveLength(MAX_PULLS);
    const gh11 = fakeGitHub({ repo: REPO, token: TOKEN, pulls: many(MAX_PULLS + 1) });
    expect(await resolvePullRequest(opts(gh11, runEvent(HEAD)))).toEqual({ kind: 'too-many', headSha: HEAD });
  });

  it('skips a closed pull request and one that targets another repository', async () => {
    for (const p of [pull({ state: 'closed' }), pull({ baseRepo: 'kitty-fixture/other' })]) {
      const gh = fakeGitHub({ repo: REPO, token: TOKEN, pulls: [p] });
      expect((await resolvePullRequest(opts(gh, runEvent(HEAD, [7])))).kind).toBe('skip');
    }
  });

  it('skips when no open pull request has the head', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, pulls: [] });
    expect((await resolvePullRequest(opts(gh, runEvent(HEAD)))).kind).toBe('skip');
  });

  it('an explicit pr-number is still verified', async () => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, pulls: [pull({ number: 12, headSha: NEWER })] });
    expect((await resolvePullRequest(opts(gh, runEvent(HEAD), 12))).kind).toBe('skip');
  });

  it.each([
    ['not a workflow_run event', { pull_request: {} }],
    ['a push run', { workflow_run: { event: 'push', head_sha: HEAD, pull_requests: [] } }],
    ['a malformed head sha', { workflow_run: { event: 'pull_request', head_sha: 'main', pull_requests: [] } }],
  ])('refuses %s', async (_what, event) => {
    const gh = fakeGitHub({ repo: REPO, token: TOKEN, pulls: [pull()] });
    const res = await resolvePullRequest(opts(gh, event)).catch((e: unknown) => e);
    // a push run is skipped; anything malformed is an error
    if (_what === 'a push run') expect(res).toMatchObject({ kind: 'skip' });
    else expect(res).toBeInstanceOf(Error);
    expect(gh.calls).toHaveLength(0);
  });
});

/** The text outside inline code spans (CommonMark: a span closes at the next backtick run of the same length). */
function outsideCode(md: string): string {
  let out = '';
  let i = 0;
  while (i < md.length) {
    if (md[i] !== '`') {
      out += md[i++];
      continue;
    }
    let n = 0;
    while (md[i + n] === '`') n++;
    let close = -1;
    for (let j = i + n; j < md.length; ) {
      if (md[j] !== '`') {
        j++;
        continue;
      }
      let m = 0;
      while (md[j + m] === '`') m++;
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      out += md.slice(i, i + n);
      i += n;
    } else i = close + n;
  }
  return out;
}

describe('commentBody', () => {
  const verdict = { state: 'failure' as const, description: '1 finding matches fail-on' };

  it('starts with the marker, carries the verdict and the analysed shas', () => {
    const body = commentBody(report([f('NEW_SCRIPTED')]), { pinFileChanged: false, verdict, headSha: HEAD, baseSha: BASE });
    expect(body.startsWith(`${COMMENT_MARKER}\n`)).toBe(true);
    expect(body).toContain('NEW_SCRIPTED');
    expect(body).toContain('failure');
    expect(body).toContain(HEAD.slice(0, 12));
    expect(body).toContain(BASE.slice(0, 12));
  });

  it('calls out a pin-file change prominently, with the CODEOWNERS defence', () => {
    const body = commentBody(report([]), { pinFileChanged: true, verdict, headSha: HEAD, baseSha: BASE });
    expect(body).toContain('[!WARNING]');
    expect(body).toContain('scriptkitty.lock.json');
    expect(body).toContain('CODEOWNERS');
    // above the summary line
    expect(body.indexOf('scriptkitty.lock.json')).toBeLessThan(body.indexOf('🐱'));
  });

  it('neutralizes mentions, backticks, comments, links, HTML and bidi characters', () => {
    const bad = '@everyone `x` <!-- y --> [click](https://evil.example/a) <img src=x onerror=alert(1)> \u202eevil';
    const body = commentBody(report([f('NEW_SCRIPTED', { name: bad, version: bad, detail: bad, lockfile: bad })]), {
      pinFileChanged: false,
      verdict,
      headSha: HEAD,
      baseSha: BASE,
    });
    expect(body.match(/<!--/g)).toHaveLength(1);
    // GitHub does not resolve mentions inside code spans; everywhere else they are broken with a ZWJ
    expect(outsideCode(body)).not.toMatch(/@everyone/);
    expect(body).toContain('@\u200deveryone');
    // links and HTML do not render inside code spans; outside them they are escaped
    expect(outsideCode(body)).not.toContain('](https://');
    expect(outsideCode(body)).not.toMatch(/(?<!\\)<img/);
    expect(body).toContain('\\<img');
    expect(body).not.toContain('\u202e');
  });

  it(`stays under GitHub's comment limit with very many findings`, () => {
    const many = Array.from({ length: 5000 }, (_, i) => f('NEW_SCRIPTED', { name: `@kitty-fixture/p${i}`, detail: 'x'.repeat(200) }));
    const body = commentBody(report(many), { pinFileChanged: true, verdict, headSha: HEAD, baseSha: BASE });
    expect(body.length).toBeLessThanOrEqual(MAX_COMMENT_CHARS);
    expect(body).toContain('CODEOWNERS');
    expect(body).toContain('failure');
    expect(body).toMatch(/more findings not shown/);
  });
});
