/**
 * The GitLab CI template (ci/gitlab/scriptkitty.gitlab-ci.yml): YAML shape, shell syntax, quoting, and the job
 * script run for real against a fake `curl` and a fake scriptkitty binary (no network, no GitLab).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const TEMPLATE = fileURLToPath(new URL('../../ci/gitlab/scriptkitty.gitlab-ci.yml', import.meta.url));
const doc = parse(readFileSync(TEMPLATE, 'utf8')) as Record<string, unknown>;
const job = doc['scriptkitty'] as Record<string, unknown>;
const script = (job['script'] as string[]).join('\n');

describe('template shape', () => {
  it('defines only the scriptkitty job', () => {
    expect(Object.keys(doc)).toEqual(['scriptkitty']);
  });

  it('runs in .pre in merge request pipelines (allowed to fail unless SCRIPTKITTY_FAIL_ON is set) and on the default branch (always allowed to fail)', () => {
    expect(job['stage']).toBe('.pre');
    expect(job['rules']).toEqual([
      { if: '$CI_PIPELINE_SOURCE == "merge_request_event" && $SCRIPTKITTY_FAIL_ON', allow_failure: false },
      { if: '$CI_PIPELINE_SOURCE == "merge_request_event"', allow_failure: true },
      { if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH', allow_failure: true },
    ]);
    expect(job['allow_failure']).toBeUndefined();
  });

  it('R96/I1: inherits nothing from default: and sets before_script, after_script and cache to empty', () => {
    expect(job['inherit']).toEqual({ default: false });
    expect(job['before_script']).toEqual([]);
    expect(job['after_script']).toEqual([]);
    expect(job['cache']).toEqual([]);
  });

  it('R96/I1: merged into a project with a hostile default:/top-level before_script, after_script and cache, it keeps none of them', () => {
    const project = {
      ...doc,
      default: { before_script: ['npm ci'], after_script: ['npm run postci'], cache: { paths: ['node_modules/'] }, image: 'node:22' },
      before_script: ['npm ci'],
      // The user's own block, merged into the included job as the docs show.
      scriptkitty: { variables: { SCRIPTKITTY_SHA256: 'a'.repeat(64) } },
      build: { stage: 'build', script: ['echo build'] },
    };
    const merged = effectiveJob(project, 'scriptkitty');
    expect(merged['before_script']).toEqual([]);
    expect(merged['after_script']).toEqual([]);
    expect(merged['cache']).toEqual([]);
    expect(String(merged['image'])).toMatch(/^buildpack-deps:bookworm-scm@sha256:[0-9a-f]{64}$/);
    expect(merged['script']).toEqual(job['script']);
    expect((merged['variables'] as Record<string, string>)['SCRIPTKITTY_VERSION']).toBe('0.1.3');
    // The model does apply defaults to a job that does not opt out.
    expect(effectiveJob(project, 'build')['before_script']).toEqual(['npm ci']);
    expect(effectiveJob(project, 'build')['cache']).toEqual({ paths: ['node_modules/'] });
  });

  it('pins the version, fetches full history, and does not default SCRIPTKITTY_SHA256 (it would shadow a global value)', () => {
    expect(job['variables']).toEqual({ GIT_DEPTH: '0', SCRIPTKITTY_VERSION: '0.1.3' });
  });

  it('uploads the code quality report from the fresh output directory, also on failure', () => {
    expect(job['artifacts']).toEqual({
      when: 'always',
      expire_in: '30 days',
      paths: ['.scriptkitty.*/scriptkitty-report.json'],
      reports: { codequality: '.scriptkitty.*/gl-code-quality-report.json' },
    });
    expect(script).toContain('OUT="$(mktemp -d "$CI_PROJECT_DIR/.scriptkitty.XXXXXX")"');
  });

  it('verifies the download against SCRIPTKITTY_SHA256, never against a downloaded SHA256SUMS', () => {
    expect(script).toContain('echo "$SCRIPTKITTY_SHA256  scriptkitty-linux-x64" | sha256sum -c -');
    expect(script).not.toMatch(/releases\/download\/[^\n]*SHA256SUMS/);
    expect(script).not.toContain('--ignore-missing');
  });

  it('has valid bash and POSIX sh syntax', () => {
    for (const sh of ['bash', 'dash']) {
      const has = spawnSync(sh, ['-c', 'true']).status === 0;
      if (!has) continue;
      const r = spawnSync(sh, ['-n'], { input: script, encoding: 'utf8' });
      expect({ sh, status: r.status, stderr: r.stderr }).toEqual({ sh, status: 0, stderr: '' });
    }
  });

  it('quotes every variable expansion and command substitution', () => {
    expect(unquotedExpansions(script)).toEqual([]);
    // The checker itself sees an unquoted one.
    expect(unquotedExpansions('echo $X "$(a $Y)" "${Z}"')).toEqual(['$X', '$Y']);
  });
});

/** Keywords `default:` (and their legacy top-level forms) give to every job (GitLab CI reference, `default`). */
const DEFAULT_KEYS = ['after_script', 'artifacts', 'before_script', 'cache', 'hooks', 'id_tokens', 'image', 'interruptible', 'retry', 'services', 'tags', 'timeout'];
const LEGACY_TOP = ['after_script', 'before_script', 'cache', 'image', 'services'];

/**
 * A model of GitLab's job resolution for these keys: the included job and a same-named local block are deep-merged
 * (local wins); then each default keyword the job does not set is taken from `default:` (or its legacy top-level
 * form), unless `inherit: default` is false or a list that leaves the keyword out.
 */
function effectiveJob(project: Record<string, unknown>, name: string): Record<string, unknown> {
  const isMap = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
  const deepMerge = (a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = isMap(out[k]) && isMap(v) ? deepMerge(out[k] as Record<string, unknown>, v) : v;
    return out;
  };
  const included = name === 'scriptkitty' ? job : {};
  const j = deepMerge(included, (project[name] as Record<string, unknown>) ?? {});
  const defaults: Record<string, unknown> = {};
  for (const k of LEGACY_TOP) if (k in project) defaults[k] = project[k];
  Object.assign(defaults, (project['default'] as Record<string, unknown>) ?? {});
  const inherit = isMap(j['inherit']) ? j['inherit']['default'] : undefined;
  for (const k of DEFAULT_KEYS) {
    if (k in j || !(k in defaults)) continue;
    if (inherit === false || (Array.isArray(inherit) && !inherit.includes(k))) continue;
    j[k] = defaults[k];
  }
  return j;
}

/** `$…` occurrences outside double quotes (single-quoted text has no expansions). Handles `$(…)` nesting. */
function unquotedExpansions(sh: string): string[] {
  const bad: string[] = [];
  type Ctx = 'top' | 'dq' | 'sub';
  const stack: Ctx[] = ['top'];
  const depth: number[] = [0];
  for (let i = 0; i < sh.length; i++) {
    const c = sh[i]!;
    const ctx = stack.at(-1)!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (ctx === 'dq') {
      if (c === '"') stack.pop();
      else if (c === '$' && sh[i + 1] === '(') {
        stack.push('sub');
        depth.push(0);
        i++;
      }
      continue;
    }
    // top level or inside $( … ): unquoted context
    if (c === '#' && (i === 0 || /\s/.test(sh[i - 1]!))) {
      while (i < sh.length && sh[i] !== '\n') i++;
      continue;
    }
    if (c === "'") {
      i = sh.indexOf("'", i + 1);
      continue;
    }
    if (c === '"') {
      stack.push('dq');
      continue;
    }
    if (c === '$') {
      bad.push(/^\$(\{[^}]*\}|\(|[A-Za-z_][A-Za-z0-9_]*|.)/.exec(sh.slice(i))![0]);
      continue;
    }
    if (ctx === 'sub') {
      if (c === '(') depth[depth.length - 1]!++;
      else if (c === ')') {
        if (depth.at(-1) === 0) {
          stack.pop();
          depth.pop();
        } else depth[depth.length - 1]!--;
      }
    }
  }
  return bad;
}

describe.skipIf(process.platform === 'win32')('template script, run against a fake curl and binary', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'scriptkitty-gltpl-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  let seq = 0;

  const FAKE_BINARY = [
    '#!/bin/sh',
    'printf "%s|%s\\n" "$(pwd)" "$*" >> "$FAKE_LOG/sk.log"',
    'out=""; failon=""; text=""',
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in --output) out="$2" ;; --fail-on=*) failon=1 ;; text) text=1 ;; esac',
    '  shift',
    'done',
    'if [ -n "$out" ]; then printf "[]\\n" > "$out"; fi',
    'if [ -n "$text" ]; then echo "FAKE-TEXT-REPORT"; fi',
    'if [ -n "$failon" ]; then exit "${FAKE_EXIT:-0}"; fi',
    'exit 0',
    '',
  ].join('\n');
  const DIGEST = createHash('sha256').update(FAKE_BINARY).digest('hex');
  const BASE = 'c'.repeat(40);

  function setup(): { project: string; log: string; env: Record<string, string> } {
    const root = join(tmp, `run-${seq++}`);
    const project = join(root, 'project');
    const bin = join(root, 'fakebin');
    const log = join(root, 'log');
    for (const d of [project, bin, log, join(root, 'home'), join(root, 'tmp')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(root, 'binary'), FAKE_BINARY);
    // A fake curl: records the URL (its last argument) and writes the fake binary to --output.
    writeFileSync(
      join(bin, 'curl'),
      [
        '#!/bin/sh',
        'out=""; url=""',
        'while [ "$#" -gt 0 ]; do',
        '  if [ "$1" = "--output" ]; then out="$2"; shift; fi',
        '  url="$1"; shift',
        'done',
        'printf "%s\\n" "$url" >> "$FAKE_LOG/curl.log"',
        'cp "$FAKE_SCRIPTKITTY" "$out"',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'curl'), 0o755);
    const env: Record<string, string> = {
      PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
      HOME: join(root, 'home'),
      TMPDIR: join(root, 'tmp'),
      CI_PROJECT_DIR: project,
      CI_PIPELINE_SOURCE: 'merge_request_event',
      CI_MERGE_REQUEST_DIFF_BASE_SHA: BASE,
      SCRIPTKITTY_VERSION: '0.1.3',
      FAKE_LOG: log,
      FAKE_SCRIPTKITTY: join(root, 'binary'),
    };
    return { project, log, env };
  }

  function runJob(env: Record<string, string>, sh = 'bash') {
    const r = spawnSync(sh, ['-c', script], { env, cwd: tmp, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  const readLog = (log: string, name: string): string[] =>
    existsSync(join(log, name)) ? readFileSync(join(log, name), 'utf8').trimEnd().split('\n') : [];

  it('a correct digest: downloads the pinned release, runs the checks and the note from the repo root into a fresh dir', () => {
    const { project, log, env } = setup();
    const r = runJob({ ...env, SCRIPTKITTY_SHA256: DIGEST });
    expect(r.stderr).not.toContain('FAILED');
    expect(r.status).toBe(0);
    expect(readLog(log, 'curl.log')).toEqual(['https://github.com/ahmadjehad2000/scriptkitty/releases/download/v0.1.3/scriptkitty-linux-x64']);
    const dirs = readdirSync(project).filter((n) => n.startsWith('.scriptkitty.'));
    expect(dirs).toHaveLength(1);
    expect(dirs[0]).toMatch(/^\.scriptkitty\.[A-Za-z0-9]{6}$/);
    const out = join(project, dirs[0]!);
    expect(readLog(log, 'sk.log')).toEqual([
      `${project}|check --base ${BASE} --format gitlab --output ${out}/gl-code-quality-report.json`,
      `${project}|check --base ${BASE} --format json --output ${out}/scriptkitty-report.json`,
      `${project}|check --base ${BASE} --format text`,
      `${project}|gitlab-note --report ${out}/scriptkitty-report.json`,
    ]);
    expect(readFileSync(join(out, 'gl-code-quality-report.json'), 'utf8')).toBe('[]\n');
    // I3: the findings reach the job log, with no token.
    expect(r.stdout).toContain('FAKE-TEXT-REPORT');
  });

  it.skipIf(spawnSync('dash', ['-c', 'true']).status !== 0)('also runs under a POSIX sh (dash)', () => {
    const { log, env } = setup();
    const r = runJob({ ...env, SCRIPTKITTY_SHA256: DIGEST }, 'dash');
    expect(r.status).toBe(0);
    expect(readLog(log, 'sk.log')).toHaveLength(4);
    const bad = runJob({ ...setup().env, SCRIPTKITTY_SHA256: `${DIGEST.slice(0, 63)}\n` }, 'dash');
    expect(bad.status).toBe(2);
  });

  it('SCRIPTKITTY_FAIL_ON is passed to --fail-on; a policy failure still posts the note, then fails the job', () => {
    const { log, env } = setup();
    const r = runJob({ ...env, SCRIPTKITTY_SHA256: DIGEST, SCRIPTKITTY_FAIL_ON: 'changed,new', FAKE_EXIT: '1' });
    expect(r.status).toBe(1);
    const lines = readLog(log, 'sk.log');
    expect(lines[0]).toMatch(/--format gitlab --output \S+ --fail-on=changed,new$/);
    expect(lines[3]).toContain('gitlab-note --report');
  });

  it('I3: SCRIPTKITTY_DEEP=true passes --deep to every check; any other non-empty value but false fails closed', () => {
    const { log, env } = setup();
    const r = runJob({ ...env, SCRIPTKITTY_SHA256: DIGEST, SCRIPTKITTY_DEEP: 'true' });
    expect(r.status).toBe(0);
    const lines = readLog(log, 'sk.log').filter((l) => l.includes('|check '));
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(l).toMatch(/ --deep( |$)/);
    const off = setup();
    expect(runJob({ ...off.env, SCRIPTKITTY_SHA256: DIGEST, SCRIPTKITTY_DEEP: 'false' }).status).toBe(0);
    for (const l of readLog(off.log, 'sk.log')) expect(l).not.toContain('--deep');
    const bad = setup();
    const b = runJob({ ...bad.env, SCRIPTKITTY_SHA256: DIGEST, SCRIPTKITTY_DEEP: 'yes' });
    expect(b.status).toBe(2);
    expect(b.stderr).toContain('SCRIPTKITTY_DEEP');
    expect(readLog(bad.log, 'sk.log')).toEqual([]);
  });

  it('a failing text run (the log copy) does not change the job result', () => {
    const { env } = setup();
    const failText = `${env['FAKE_SCRIPTKITTY']}.failtext`;
    writeFileSync(failText, FAKE_BINARY.replace('echo "FAKE-TEXT-REPORT', 'exit 2; echo "FAKE-TEXT-REPORT'));
    const digest = createHash('sha256').update(readFileSync(failText)).digest('hex');
    const r = runJob({ ...env, FAKE_SCRIPTKITTY: failText, SCRIPTKITTY_SHA256: digest });
    expect(r.status).toBe(0);
  });

  describe('default branch (base report for the Code Quality widget)', () => {
    const branchEnv = (env: Record<string, string>): Record<string, string> => {
      const { CI_MERGE_REQUEST_DIFF_BASE_SHA: _b, ...rest } = env;
      return {
        ...rest,
        CI_PIPELINE_SOURCE: 'push',
        CI_COMMIT_BRANCH: 'main',
        CI_DEFAULT_BRANCH: 'main',
        // Set on purpose: the default-branch path must ignore both.
        SCRIPTKITTY_FAIL_ON: 'changed,new',
        SCRIPTKITTY_GITLAB_TOKEN: 'fake-token-gitlab',
        FAKE_EXIT: '1',
      };
    };

    for (const sh of ['bash', 'dash']) {
      it.skipIf(spawnSync(sh, ['-c', 'true']).status !== 0)(`writes only the codequality report (no --base, no --fail-on, no note) and logs the text report (${sh})`, () => {
        const { project, log, env } = setup();
        const r = runJob({ ...branchEnv(env), SCRIPTKITTY_SHA256: DIGEST }, sh);
        expect(r.stderr).toBe('');
        expect(r.status).toBe(0);
        const dirs = readdirSync(project).filter((n) => n.startsWith('.scriptkitty.'));
        expect(dirs).toHaveLength(1);
        const out = join(project, dirs[0]!);
        expect(readLog(log, 'sk.log')).toEqual([`${project}|check --format gitlab --output ${out}/gl-code-quality-report.json`, `${project}|check --format text`]);
        expect(readdirSync(out)).toEqual(['gl-code-quality-report.json']);
        expect(r.stdout).toContain('FAKE-TEXT-REPORT');
      });
    }

    it('keeps the digest check: wrong fails before the binary runs, empty fails closed before any download', () => {
      const wrong = setup();
      const r = runJob({ ...branchEnv(wrong.env), SCRIPTKITTY_SHA256: 'e'.repeat(64) });
      expect(r.status).not.toBe(0);
      expect(readLog(wrong.log, 'sk.log')).toEqual([]);
      const empty = setup();
      const e = runJob(branchEnv(empty.env));
      expect(e.status).toBe(2);
      expect(e.stderr).toContain('SCRIPTKITTY_SHA256 is not set');
      expect(readLog(empty.log, 'curl.log')).toEqual([]);
    });

    it('removes planted .scriptkitty.* paths and writes into a fresh mktemp dir', () => {
      const { project, env } = setup();
      const outside = join(tmp, `outside-${seq++}`);
      mkdirSync(outside);
      symlinkSync(outside, join(project, '.scriptkitty.AAAAAA'));
      const r = runJob({ ...branchEnv(env), SCRIPTKITTY_SHA256: DIGEST });
      expect(r.status).toBe(0);
      expect(readdirSync(outside)).toEqual([]);
      const dirs = readdirSync(project).filter((n) => n.startsWith('.scriptkitty.'));
      expect(dirs).toHaveLength(1);
      expect(lstatSync(join(project, dirs[0]!)).isDirectory()).toBe(true);
    });
  });

  it('a wrong digest fails before the binary runs', () => {
    const { log, env } = setup();
    const r = runJob({ ...env, SCRIPTKITTY_SHA256: 'e'.repeat(64) });
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain('FAILED');
    expect(readLog(log, 'sk.log')).toEqual([]);
  });

  it('an empty SCRIPTKITTY_SHA256 fails closed with a message naming where to get it, before any download', () => {
    const { log, env } = setup();
    for (const value of [undefined, '']) {
      const r = runJob(value === undefined ? env : { ...env, SCRIPTKITTY_SHA256: value });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('SCRIPTKITTY_SHA256 is not set');
      expect(r.stderr).toContain('SHA256SUMS');
      expect(r.stderr).toContain('gh attestation verify');
    }
    expect(readLog(log, 'curl.log')).toEqual([]);
  });

  it.each([
    ['too short', 'abc'],
    ['upper case', 'E'.repeat(64)],
    ['two lines', `${DIGEST}  x\n${DIGEST}`],
    ['63 hex digits and a newline', `${DIGEST.slice(0, 63)}\n`],
    ['a space', `${DIGEST.slice(0, 63)} `],
  ])('a malformed SCRIPTKITTY_SHA256 (%s) fails closed before any download', (_what, value) => {
    const { log, env } = setup();
    const r = runJob({ ...env, SCRIPTKITTY_SHA256: value });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('64 lowercase hex');
    expect(readLog(log, 'curl.log')).toEqual([]);
  });

  it('removes .scriptkitty.* paths planted in the checkout (a symlink is removed, its target untouched)', () => {
    const { project, env } = setup();
    const outside = join(tmp, `outside-${seq++}`);
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep'), 'x');
    symlinkSync(outside, join(project, '.scriptkitty.AAAAAA'));
    mkdirSync(join(project, '.scriptkitty.forged'));
    writeFileSync(join(project, '.scriptkitty.forged', 'gl-code-quality-report.json'), '[{"forged":true}]');
    const r = runJob({ ...env, SCRIPTKITTY_SHA256: DIGEST });
    expect(r.status).toBe(0);
    expect(readdirSync(outside)).toEqual(['keep']);
    const dirs = readdirSync(project).filter((n) => n.startsWith('.scriptkitty.'));
    expect(dirs).toHaveLength(1);
    expect(lstatSync(join(project, dirs[0]!)).isDirectory()).toBe(true);
    expect(dirs[0]).not.toBe('.scriptkitty.forged');
  });
});
