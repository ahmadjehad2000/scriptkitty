import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEVERITY, UsageError } from '../../src/core/model.js';
import type { Finding, FindingKind, Report } from '../../src/core/model.js';
import { renderJson } from '../../src/report/json.js';
import { renderMarkdown, escapeMd } from '../../src/report/markdown.js';
import { sanitizeText } from '../../src/report/sanitize.js';
import { renderText } from '../../src/report/text.js';
import { validateReport } from '../../src/report/validate.js';

function f(kind: FindingKind, extra: Partial<Finding> = {}): Finding {
  return { kind, severity: SEVERITY[kind], name: '@kitty-fixture/a', detail: 'd', ...extra };
}

function report(findings: Finding[], pm: 'npm' | 'yarn-classic' = 'npm'): Report {
  return {
    schemaVersion: 1,
    tool: { name: 'scriptkitty', version: '0.1.2' },
    lockfiles: [{ path: 'package-lock.json', pm }],
    summary: { deps: 10, scripted: 3, changed: 1, new: 1, unverifiable: 0, pending: 0, incomplete: 0 },
    findings,
  };
}

const fixed = report([
  f('CHANGED_APPROVED', { version: '1.0.1', fromVersion: '1.0.0', detail: 'postinstall changed' }),
  f('NEW_SCRIPTED', { name: '@kitty-fixture/b', version: '2.0.0', detail: 'new install script' }),
]);

describe('text', () => {
  it('renders summary and findings', () => {
    expect(renderText(fixed, { color: false })).toBe(
      [
        '🐱 10 deps · 3 run install scripts · 1 changed since approval (@kitty-fixture/a 1.0.0→1.0.1) · 1 new · 0 unverifiable',
        'HIGH CHANGED_APPROVED @kitty-fixture/a@1.0.1 (from 1.0.0) — postinstall changed',
        'HIGH NEW_SCRIPTED @kitty-fixture/b@2.0.0 — new install script',
        '',
      ].join('\n'),
    );
  });
  it('colors only when asked, from fixed codes', () => {
    expect(renderText(fixed, { color: false })).not.toContain('\u001b');
    expect(renderText(fixed, { color: true })).toContain('\u001b[31mHIGH CHANGED_APPROVED\u001b[0m');
  });
  it('adds the yarn 1 note', () => {
    expect(renderText(report([], 'yarn-classic'), { color: false })).toContain(
      'note: Yarn 1 runs every install script; scriptkitty can report but not prevent them',
    );
  });
  it.each([
    '::error::pwned',
    'a\n::set-output name=x::y',
    'x\u202eevil',
    'a\u001b[31mred',
    '##[error]x',
  ])('sanitizes hostile name %j', (name) => {
    const out = renderText(report([f('NEW_SCRIPTED', { name, version: name, detail: name })]), { color: false });
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    for (const line of out.split('\n')) {
      expect(line.startsWith('::') || line.startsWith('##[')).toBe(false);
    }
    expect(out.split('\n').length).toBe(3);
  });
});

describe('sanitizeText', () => {
  it('escapes and truncates', () => {
    expect(sanitizeText('a\nb\u202ec\u2028\ufeff\u0085')).toBe('a\\u000ab\\u202ec\\u2028\\ufeff\\u0085');
    const long = sanitizeText('x'.repeat(1000));
    expect(long.length).toBe(300);
    expect(long.endsWith('…')).toBe(true);
    expect(sanitizeText('\n'.repeat(100), 20).length).toBeLessThanOrEqual(20);
  });
});

describe('json', () => {
  it('is stable and round-trips through the validator', () => {
    const out = renderJson(fixed);
    expect(out).toBe(JSON.stringify(fixed, null, 2) + '\n');
    expect(validateReport(JSON.parse(out))).toEqual(fixed);
  });
});

describe('markdown', () => {
  it('escapes markup, mentions, issue refs, comments, links', () => {
    const e = escapeMd('`*_[]<>| @user #123 <!-- --> a\nb');
    expect(e).not.toContain('\n');
    expect(e).toContain('\\`\\*\\_\\[\\]\\<\\>\\|');
    expect(e).toContain('@\u200duser');
    expect(e).toContain('#\u200d123');
    expect(e).not.toContain('<!--');
    expect(e).not.toContain('-->');
    expect(escapeMd('see https://evil.example/x`y')).toBe('see ``https://evil.example/x`y``');
  });
  it('renders with marker once and pin warning', () => {
    const md = renderMarkdown(fixed, { pinFileChanged: true });
    expect(md.startsWith('<!-- scriptkitty -->\n')).toBe(true);
    expect(md).toContain('> [!WARNING]\n> ⚠️ **scriptkitty.lock.json changed in this pull request.**');
    expect(md).toContain('CODEOWNERS');
    // above the summary, so it cannot be missed
    expect(md.indexOf('[!WARNING]')).toBeLessThan(md.indexOf('🐱'));
    expect(md.match(/<!-- scriptkitty -->/g)).toHaveLength(1);
    expect(renderMarkdown(fixed)).not.toContain('⚠️');
  });
  it('cannot be forged by hostile data', () => {
    const bad = '<!-- scriptkitty -->`\n@user #1 https://x.test --> ![i](u)';
    const md = renderMarkdown(report([f('NEW_SCRIPTED', { name: bad, version: bad, detail: bad })]));
    expect(md.match(/<!-- scriptkitty -->/g)).toHaveLength(1);
    expect(md.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(1);
    expect(md).toContain('`https://x.test`');
  });
});

describe('validateReport', () => {
  it('accepts meta and optional fields', () => {
    const r = report([f('STALE_PIN', { line: 3, lockfile: 'x', digest: 'd', opaque: true })]);
    r.meta = { pinFileChanged: true };
    expect(validateReport(JSON.parse(renderJson(r)))).toEqual(r);
  });
  it.each([
    ['extra top key', (r: any) => { r.extra = 1; }],
    ['missing key', (r: any) => { delete r.summary; }],
    ['bad schemaVersion', (r: any) => { r.schemaVersion = 2; }],
    ['bad pm', (r: any) => { r.lockfiles[0].pm = 'x'; }],
    ['bad kind', (r: any) => { r.findings[0].kind = 'NOPE'; }],
    ['severity mismatch', (r: any) => { r.findings[0].severity = 'info'; }],
    ['extra finding key', (r: any) => { r.findings[0].x = 1; }],
    ['bad line', (r: any) => { r.findings[0].line = 0; }],
    ['bad summary', (r: any) => { r.summary.deps = -1; }],
    ['bad meta', (r: any) => { r.meta = { x: 1 }; }],
    ['non object', (r: any) => { r.tool = 'x'; }],
  ])('rejects %s', (_n, mutate) => {
    const r = JSON.parse(renderJson(fixed));
    mutate(r);
    expect(() => validateReport(r)).toThrow(UsageError);
  });
  it('names a hostile unknown key safely and clipped', () => {
    const r: any = JSON.parse(renderJson(fixed));
    r['a\n::x' + 'y'.repeat(200)] = 1;
    try {
      validateReport(r);
      expect.unreachable();
    } catch (e) {
      const m = (e as Error).message;
      expect(m).not.toContain('\n');
      expect(m.length).toBeLessThan(200);
    }
  });
  it('schema file agrees with the model', () => {
    const s = JSON.parse(readFileSync('schema/report.v1.json', 'utf8'));
    expect(s.properties.findings.items.properties.kind.enum.sort()).toEqual(Object.keys(SEVERITY).sort());
    expect(s.properties.meta.properties.pinFileChanged.type).toBe('boolean');
  });
});

describe('fix round 1', () => {
  const longName = '@kitty-fixture/' + 'n'.repeat(400);
  const big = report([f('CHANGED_APPROVED', { name: longName, version: '2', fromVersion: '1' })]);
  it('never clips the counts', () => {
    for (const out of [renderText(big, { color: false }), renderMarkdown(big)]) {
      expect(out).toContain('· 1 new · 0 unverifiable');
    }
  });
  it.each(['\u200b', '\u2060', '\u00ad', '\u061c', '\u3164', '\u{E0041}', '\u00a0'])('escapes invisible %j', (c) => {
    const out = sanitizeText(`a${c}b`);
    expect(out).not.toContain(c);
    expect(out).toMatch(/^a\\u\{?[0-9a-fA-F]+\}?b$/);
  });
  it('escapes astral tag chars with braces', () => {
    expect(sanitizeText('\u{E0041}')).toBe('\\u{E0041}');
  });
  it('rejects prototype keys', () => {
    for (const k of ['__proto__', 'constructor']) {
      const r = JSON.parse(renderJson(fixed).replace('"schemaVersion"', `"${k}": 1, "schemaVersion"`));
      expect(() => validateReport(r)).toThrow(UsageError);
    }
  });
  it('markdown has yarn note and option overrides meta', () => {
    expect(renderMarkdown(report([], 'yarn-classic'))).toContain('Yarn 1 runs every install script');
    const r = report([]);
    r.meta = { pinFileChanged: true };
    expect(renderMarkdown(r, { pinFileChanged: false })).not.toContain('⚠️');
    expect(renderMarkdown(r)).toContain('⚠️');
  });
});
