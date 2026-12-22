import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main, type Io } from '../../src/cli.js';
import { SEVERITY, UsageError, type Finding, type FindingKind, type Report } from '../../src/core/model.js';
import { GitLabApiError, MAX_NOTE_CHARS, mrNoteBody, NOTE_MARKER, upsertMrNote } from '../../src/integrations/gitlab.js';
import { renderMarkdown } from '../../src/report/markdown.js';
import { fakeGitLab, SELF_ID, type FakeNote } from '../helpers/fake-gitlab.js';

const TOKEN = 'fake-token-gitlab';
const PROJECT = '1234';
const IID = 7;

function f(kind: FindingKind, extra: Partial<Finding> = {}): Finding {
  return { kind, severity: SEVERITY[kind], name: '@kitty-fixture/a', version: '1.0.0', detail: 'install script added', ...extra };
}
function report(findings: Finding[]): Report {
  return {
    schemaVersion: 1,
    tool: { name: 'scriptkitty', version: '0.1.3' },
    lockfiles: [{ path: 'package-lock.json', pm: 'npm' }],
    summary: { deps: 1, scripted: 1, changed: 0, new: findings.length, unverifiable: 0, pending: 0, incomplete: 0 },
    findings,
  };
}
const note = (id: number, body: string, authorId = SELF_ID, extra: Partial<FakeNote> = {}): FakeNote => ({ id, body, authorId, ...extra });
const opts = (gl: ReturnType<typeof fakeGitLab>, body = `${NOTE_MARKER}\nnew`) => ({
  api: gl.api,
  projectId: PROJECT,
  mrIid: IID,
  token: TOKEN,
  body,
  fetch: gl.fetch,
});

describe('upsertMrNote', () => {
  it('creates the note when no marker note exists, sending PRIVATE-TOKEN and refusing redirects', async () => {
    const gl = fakeGitLab({ token: TOKEN, notes: [note(1, 'looks good')] });
    expect(await upsertMrNote(opts(gl))).toBe('created');
    expect(gl.notes.filter((n) => n.body.startsWith(NOTE_MARKER))).toHaveLength(1);
    expect(gl.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/v4/user',
      'GET /api/v4/projects/1234/merge_requests/7/notes',
      'POST /api/v4/projects/1234/merge_requests/7/notes',
    ]);
    expect(gl.calls.every((c) => c.hasToken && c.redirect === 'error')).toBe(true);
  });

  it('updates its own marker note found on page 2 (x-next-page)', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => note(i + 1, `note ${i}`, 5));
    const gl = fakeGitLab({ token: TOKEN, notes: [...filler, note(500, `${NOTE_MARKER}\nold`)] });
    expect(await upsertMrNote(opts(gl))).toBe('updated');
    expect(gl.notes.find((n) => n.id === 500)!.body).toBe(`${NOTE_MARKER}\nnew`);
    const lists = gl.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/notes'));
    expect(lists.map((c) => c.query['page'])).toEqual(['1', '2']);
    expect(lists.every((c) => c.query['per_page'] === '100')).toBe(true);
    expect(gl.calls.at(-1)!.method).toBe('PUT');
  });

  it('follows a Link rel="next" header when x-next-page is absent', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => note(i + 1, `note ${i}`, 5));
    const gl = fakeGitLab({ token: TOKEN, paging: 'link', notes: [...filler, note(500, `${NOTE_MARKER}\nold`)] });
    expect(await upsertMrNote(opts(gl))).toBe('updated');
    expect(gl.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/notes')).map((c) => c.query['page'])).toEqual(['1', '2']);
  });

  it('stops on the first page when the response carries no paging headers', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => note(i + 1, `note ${i}`, 5));
    const gl = fakeGitLab({ token: TOKEN, paging: 'none', notes: [...filler, note(500, `${NOTE_MARKER}\nold`)] });
    expect(await upsertMrNote(opts(gl))).toBe('created');
    expect(gl.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/notes'))).toHaveLength(1);
  });

  it('never sends the token to a Link that leaves the API origin', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => note(i + 1, `note ${i}`, 5));
    const gl = fakeGitLab({ token: TOKEN, paging: 'link', notes: [...filler, note(500, `${NOTE_MARKER}\nold`)] });
    gl.nextLink = 'https://evil.kitty-fixture.invalid/api/v4/projects/1234/merge_requests/7/notes?page=2';
    await expect(upsertMrNote(opts(gl))).rejects.toThrow(GitLabApiError);
    expect(gl.calls.every((c) => c.origin === 'https://gitlab.kitty-fixture.invalid')).toBe(true);
    expect(gl.calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('never follows a Link to another path on the same origin', async () => {
    const filler = Array.from({ length: 150 }, (_, i) => note(i + 1, `note ${i}`, 5));
    const gl = fakeGitLab({ token: TOKEN, paging: 'link', notes: filler });
    gl.nextLink = 'https://gitlab.kitty-fixture.invalid/-/profile/personal_access_tokens?page=2';
    await expect(upsertMrNote(opts(gl))).rejects.toThrow(GitLabApiError);
    expect(gl.calls.filter((c) => !c.path.startsWith('/api/v4/'))).toEqual([]);
  });

  it('stops paging at the page cap', async () => {
    const gl = fakeGitLab({ token: TOKEN, notes: [] });
    gl.endless = true;
    expect(await upsertMrNote(opts(gl))).toBe('created');
    expect(gl.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/notes'))).toHaveLength(100);
  });

  it("leaves a marker note written by another user alone and creates its own", async () => {
    const gl = fakeGitLab({ token: TOKEN, notes: [note(1, `${NOTE_MARKER}\nforged`, 99)] });
    expect(await upsertMrNote(opts(gl))).toBe('created');
    expect(gl.notes.find((n) => n.id === 1)!.body).toBe(`${NOTE_MARKER}\nforged`);
    expect(gl.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('ignores its own notes without the marker at the start, and system notes', async () => {
    const gl = fakeGitLab({
      token: TOKEN,
      notes: [note(1, `hello ${NOTE_MARKER}`), note(2, `${NOTE_MARKER}\nsys`, SELF_ID, { system: true })],
    });
    expect(await upsertMrNote(opts(gl))).toBe('created');
    expect(gl.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it.each([403, 404])('falls back to POST when the PUT answers %i', async (status) => {
    const gl = fakeGitLab({ token: TOKEN, notes: [note(1, `${NOTE_MARKER}\nold`)] });
    gl.failWith = { match: /^PUT /, status };
    expect(await upsertMrNote(opts(gl))).toBe('created');
    expect(gl.calls.slice(-2).map((c) => c.method)).toEqual(['PUT', 'POST']);
  });

  it('does not fall back on other PUT failures', async () => {
    const gl = fakeGitLab({ token: TOKEN, notes: [note(1, `${NOTE_MARKER}\nold`)] });
    gl.failWith = { match: /^PUT /, status: 500 };
    await expect(upsertMrNote(opts(gl))).rejects.toThrow('GitLab API PUT update note failed: HTTP 500');
    expect(gl.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('fails when GET /user fails, before touching notes', async () => {
    const gl = fakeGitLab({ token: TOKEN });
    gl.failWith = { match: /\/user$/, status: 401 };
    await expect(upsertMrNote(opts(gl))).rejects.toThrow('GitLab API GET current user failed: HTTP 401');
    expect(gl.calls).toHaveLength(1);
  });

  it('never puts the token in an error, even when fetch throws a message carrying it', async () => {
    const boom = (async (_u: unknown, init?: RequestInit) => {
      throw new TypeError(`bad header ${new Headers(init?.headers).get('private-token')}`);
    }) as typeof fetch;
    const err = await upsertMrNote({ api: 'https://gitlab.kitty-fixture.invalid/api/v4', projectId: PROJECT, mrIid: IID, token: TOKEN, body: 'x', fetch: boom }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GitLabApiError);
    expect(String((err as Error).message)).not.toContain(TOKEN);
    expect(String((err as Error).message)).toContain('TypeError');
  });

  it.each([
    ['token with a newline', { token: 'fake-token-a\nX-Evil: 1' }, 'SCRIPTKITTY_GITLAB_TOKEN'],
    ['empty token', { token: '' }, 'SCRIPTKITTY_GITLAB_TOKEN'],
    ['non-numeric project id', { projectId: '../../users' }, 'project id'],
    ['bad merge request iid', { mrIid: 0 }, 'merge request'],
    ['non-http api URL', { api: 'file:///etc/passwd' }, 'API URL'],
    ['api URL with credentials', { api: 'https://u:fake-token-p@gitlab.kitty-fixture.invalid/api/v4' }, 'API URL'],
  ])('rejects a %s without echoing it', async (_what, bad, msg) => {
    const gl = fakeGitLab({ token: TOKEN });
    const err = await upsertMrNote({ ...opts(gl), ...bad }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UsageError);
    expect((err as Error).message).toContain(msg);
    expect((err as Error).message).not.toContain('fake-token');
    expect(gl.calls).toHaveLength(0);
  });
});

/** The body with every inline code span removed (fences of equal length, per CommonMark). */
function stripCodeSpans(md: string): string {
  let out = '';
  let i = 0;
  while (i < md.length) {
    if (md[i] !== '`') {
      out += md[i++];
      continue;
    }
    let n = 0;
    while (md[i + n] === '`') n++;
    const fence = '`'.repeat(n);
    let j = i + n;
    let close = -1;
    while ((j = md.indexOf(fence, j)) !== -1) {
      if (md[j + n] !== '`' && md[j - 1] !== '`') {
        close = j;
        break;
      }
      while (md[j] === '`') j++;
    }
    if (close === -1) {
      out += fence;
      i += n;
    } else {
      out += '<code>';
      i = close + n;
    }
  }
  return out;
}

describe('mrNoteBody (R93: GitLab quick actions and references)', () => {
  const PAYLOADS = ['/approve', '/merge', '/unlabel ~bug', '@all', '~label', '#1', '!1', '%m', '$x$', '[[w]]', '&1'];
  const hostile: Finding[] = [
    f('CHANGED_APPROVED', { name: '/approve', version: '2.0.0\n/merge', fromVersion: '/approve', detail: '/approve' }),
    f('NEW_SCRIPTED', { name: '@kitty-fixture/x\n/merge', detail: 'x\n/merge @all' }),
    f('NEW_SCRIPTED', { name: '@all', detail: '~label #1 !1 %m $x$ [[w]] &1' }),
    f('NEW_SCRIPTED', { name: '~label', version: '#1', detail: 'a\r\n/approve' }),
    f('NEW_SCRIPTED', { name: '!1', detail: 'a\u2028/unlabel ~bug\u0085/merge' }),
    f('UNVERIFIABLE', { name: '%m', version: '$x$', detail: '`/approve`' }),
    f('INCOMPLETE', { name: '[[w]]', detail: '``$x$``', lockfile: '\n/approve/package-lock.json', line: 3 }),
  ];
  const body = mrNoteBody(report(hostile), { pinFileChanged: true });

  it('starts with the marker', () => {
    expect(body.startsWith(`${NOTE_MARKER}\n`)).toBe(true);
  });

  it('has no line that begins with a quick action (even after spaces or a quote marker)', () => {
    for (const line of body.split(/\r\n|\r|\n|\u2028|\u2029|\u0085/)) expect(line).not.toMatch(/^[\s>]*\//);
    expect(body).not.toMatch(/[\r\u2028\u2029\u0085]/);
  });

  it('keeps every attacker payload inside code spans', () => {
    const outside = stripCodeSpans(body);
    for (const p of PAYLOADS) expect(outside).not.toContain(p);
    // GitLab inline math is $`…`$: no dollar may sit next to a code span outside it.
    expect(outside).not.toContain('$');
    for (const p of ['/approve', '@all', '~label', '[[w]]']) expect(body).toContain(p);
  });

  it('renders each finding with name, detail and lockfile in code spans', () => {
    const line = body.split('\n').find((l) => l.includes('`%m@'))!;
    expect(line).toBe('- **HIGH** `UNVERIFIABLE` `%m@$x$` — `` `/approve` ``');
  });

  it('leaves the GitHub markdown unchanged (detail escaped, not code-spanned)', () => {
    const r = report([f('NEW_SCRIPTED', { detail: 'see @all' })]);
    expect(renderMarkdown(r)).toContain('— see @\u200dall');
    expect(renderMarkdown(r, { flavor: 'github' })).toBe(renderMarkdown(r));
    expect(renderMarkdown(r, { flavor: 'gitlab' })).toContain('— `see @all`');
  });

  it('clamps a huge report below the note limit', () => {
    const many = Array.from({ length: 20_000 }, (_, i) => f('NEW_SCRIPTED', { name: `@kitty-fixture/p${i}`, detail: 'd'.repeat(200) }));
    const big = mrNoteBody(report(many), {});
    expect(big.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
    expect(big).toContain('more findings not shown');
  });
});

describe('cli gitlab-note', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'scriptkitty-gitlab-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  let seq = 0;
  const reportFile = (content: string): string => {
    const dir = join(tmp, `r${seq++}`);
    mkdirSync(dir);
    writeFileSync(join(dir, 'scriptkitty-report.json'), content);
    return dir;
  };
  const goodReport = JSON.stringify(report([f('NEW_SCRIPTED', { name: '/approve', detail: '/merge' })]));
  const ENV = { CI_API_V4_URL: 'https://gitlab.kitty-fixture.invalid/api/v4', CI_PROJECT_ID: PROJECT, CI_MERGE_REQUEST_IID: String(IID) };

  async function run(argv: string[], env: Record<string, string>, gl = fakeGitLab({ token: TOKEN }), cwd = reportFile(goodReport)) {
    const out: string[] = [];
    const err: string[] = [];
    const io: Io = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd, env };
    const code = await main(argv, io, { fetch: gl.fetch });
    return { code, out: out.join(''), err: err.join(''), gl };
  }

  it('without SCRIPTKITTY_GITLAB_TOKEN prints "skipping MR note" and exits 0 without any request', async () => {
    const r = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], ENV);
    expect(r.code).toBe(0);
    expect(r.out).toContain('skipping MR note');
    expect(r.gl.calls).toHaveLength(0);
  });

  it('outside a merge request pipeline skips with exit 0', async () => {
    const { CI_MERGE_REQUEST_IID: _, ...env } = ENV;
    const r = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], { ...env, SCRIPTKITTY_GITLAB_TOKEN: TOKEN });
    expect(r.code).toBe(0);
    expect(r.out).toContain('skipping MR note');
    expect(r.gl.calls).toHaveLength(0);
  });

  it('creates the note, then updates it on the next run; the token never reaches the output', async () => {
    const gl = fakeGitLab({ token: TOKEN });
    const env = { ...ENV, SCRIPTKITTY_GITLAB_TOKEN: TOKEN };
    const first = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], env, gl);
    expect(first.code).toBe(0);
    expect(first.out).toBe('created MR note\n');
    const second = await run(['gitlab-note', '--report=scriptkitty-report.json'], env, gl);
    expect(second.out).toBe('updated MR note\n');
    expect(gl.notes).toHaveLength(1);
    expect(gl.notes[0]!.body.startsWith(NOTE_MARKER)).toBe(true);
    expect(gl.notes[0]!.body.split('\n').some((l) => l.startsWith('/'))).toBe(false);
    expect(first.out + first.err + second.out + second.err).not.toContain(TOKEN);
  });

  it('warns in the note when scriptkitty.lock.json differs from CI_MERGE_REQUEST_DIFF_BASE_SHA', async () => {
    const dir = reportFile(goodReport);
    const git = (...a: string[]): string =>
      execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=kitty-fixture', '-c', 'user.email=kitty-fixture@example.invalid', ...a], {
        cwd: dir,
        encoding: 'utf8',
      });
    git('init', '-q');
    writeFileSync(join(dir, 'scriptkitty.lock.json'), '{}\n');
    git('add', 'scriptkitty.lock.json');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD').trim();
    const env = { ...ENV, SCRIPTKITTY_GITLAB_TOKEN: TOKEN, CI_MERGE_REQUEST_DIFF_BASE_SHA: base };

    const same = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], env, undefined, dir);
    expect(same.code).toBe(0);
    expect(same.gl.notes[0]!.body).not.toContain('changed in this merge request');

    writeFileSync(join(dir, 'scriptkitty.lock.json'), '{"approve":"me"}\n');
    const changed = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], env, undefined, dir);
    expect(changed.code).toBe(0);
    expect(changed.gl.notes[0]!.body).toContain('scriptkitty.lock.json changed in this merge request');
  });

  it('an API failure exits 2 with the route and status, never the token', async () => {
    const gl = fakeGitLab({ token: TOKEN });
    gl.failWith = { match: /^POST /, status: 500 };
    const r = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], { ...ENV, SCRIPTKITTY_GITLAB_TOKEN: TOKEN }, gl);
    expect(r.code).toBe(2);
    expect(r.err).toBe('error: GitLab API POST create note failed: HTTP 500\n');
  });

  it('--report is required', async () => {
    const r = await run(['gitlab-note'], { ...ENV, SCRIPTKITTY_GITLAB_TOKEN: TOKEN });
    expect(r.code).toBe(2);
    expect(r.err).toContain('gitlab-note needs --report <file>');
  });

  it('an invalid or unreadable report exits 2 before any request', async () => {
    const env = { ...ENV, SCRIPTKITTY_GITLAB_TOKEN: TOKEN };
    const bad = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], env, undefined, reportFile('{"schemaVersion":2}'));
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('invalid report');
    expect(bad.gl.calls).toHaveLength(0);
    const notJson = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], env, undefined, reportFile('nope'));
    expect(notJson.code).toBe(2);
    expect(notJson.err).toContain('not valid JSON');
    const missing = await run(['gitlab-note', '--report', 'missing\n::stop-commands::x.json'], env);
    expect(missing.code).toBe(2);
    expect(missing.err).toMatch(/^error: cannot read --report /);
    expect(missing.err).not.toContain('\n::');
  });

  it('a missing CI_API_V4_URL or CI_PROJECT_ID with a token is a usage error', async () => {
    const r = await run(['gitlab-note', '--report', 'scriptkitty-report.json'], { CI_MERGE_REQUEST_IID: '7', SCRIPTKITTY_GITLAB_TOKEN: TOKEN });
    expect(r.code).toBe(2);
    expect(r.err).toContain('CI_API_V4_URL');
  });

  it('is listed in --help', async () => {
    const r = await run(['--help'], {});
    expect(r.out).toContain('gitlab-note');
  });
});
