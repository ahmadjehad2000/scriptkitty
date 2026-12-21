import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { SEVERITY } from '../../src/core/model.js';
import type { Finding, FindingKind, Report } from '../../src/core/model.js';
import { renderSarif } from '../../src/report/sarif.js';

// Both packages are CommonJS with a default export; require() sidesteps NodeNext default-interop typing.
const require = createRequire(import.meta.url);
type Validator = ((x: unknown) => boolean) & { errors?: unknown };
const Ajv04 = require('ajv-draft-04') as new (o: object) => { compile(s: object): Validator };
const addFormats = require('ajv-formats') as (a: unknown) => void;

// Official SARIF 2.1.0 schema (draft-04), vendored; source URL and sha256 in test/schemas/sarif-2.1.0.json.source.
const schema = JSON.parse(readFileSync(new URL('../schemas/sarif-2.1.0.json', import.meta.url), 'utf8')) as object;
const ajv = new Ajv04({ strictRequired: false, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(schema);

const KINDS: FindingKind[] = ['CHANGED_APPROVED', 'NEW_SCRIPTED', 'UNVERIFIABLE', 'PENDING', 'PM_APPROVED_UNPINNED', 'STALE_PIN', 'INCOMPLETE'];

function f(kind: FindingKind, extra: Partial<Finding> = {}): Finding {
  return { kind, severity: SEVERITY[kind], name: '@kitty-fixture/a', detail: 'd', ...extra };
}

function report(findings: Finding[]): Report {
  return {
    schemaVersion: 1,
    tool: { name: 'scriptkitty', version: '0.1.0' },
    lockfiles: [{ path: 'package-lock.json', pm: 'npm' }],
    summary: { deps: 1, scripted: 1, changed: 0, new: 0, unverifiable: 0, pending: 0, incomplete: 0 },
    findings,
  };
}

const parse = (r: Report): any => JSON.parse(renderSarif(r));

describe('sarif', () => {
  it('validates against the official SARIF 2.1.0 schema (empty and every kind)', () => {
    for (const r of [report([]), report(KINDS.map((k) => f(k, { version: '1.0.0', lockfile: 'package-lock.json', line: 7 })))]) {
      const ok = validate(JSON.parse(renderSarif(r)));
      expect(validate.errors).toBeNull();
      expect(ok).toBe(true);
    }
  });

  it('has driver, one rule per kind, levels, locations and fingerprints', () => {
    const s = parse(report([f('CHANGED_APPROVED', { version: '1.0.1', lockfile: 'a/package-lock.json', line: 12 }), f('PENDING', { lockfile: 'x.lock' }), f('STALE_PIN')]));
    expect(s.version).toBe('2.1.0');
    const run = s.runs[0];
    expect(run.tool.driver.name).toBe('scriptkitty');
    expect(run.tool.driver.version).toBe('0.1.0');
    expect(run.tool.driver.rules.map((x: any) => x.id)).toEqual(KINDS);
    for (const rule of run.tool.driver.rules) {
      expect(rule.helpUri).toBe('https://github.com/ahmadjehad2000/scriptkitty#what-it-flags-on-every-pr');
      expect(rule.shortDescription.text.length).toBeGreaterThan(5);
    }
    const [a, b, c] = run.results;
    expect(a.level).toBe('error');
    expect(a.ruleId).toBe('CHANGED_APPROVED');
    expect(run.tool.driver.rules[a.ruleIndex].id).toBe('CHANGED_APPROVED');
    expect(a.locations[0].physicalLocation.artifactLocation.uri).toBe('a/package-lock.json');
    expect(a.locations[0].physicalLocation.region.startLine).toBe(12);
    expect(b.level).toBe('warning');
    expect(b.locations[0].physicalLocation.region.startLine).toBe(1);
    expect(c.level).toBe('note');
    expect(a.partialFingerprints['scriptkitty/v1']).toMatch(/^[0-9a-f]{64}$/);
    expect(a.partialFingerprints['scriptkitty/v1']).not.toBe(b.partialFingerprints['scriptkitty/v1']);
    expect(a.message.markdown).toBeUndefined();
  });

  it('fingerprint is a hash of the canonical JSON array [kind,name,version,path]', async () => {
    const { sha256Hex } = await import('../../src/core/canonical.js');
    const s = parse(report([f('NEW_SCRIPTED', { version: '2.0.0', lockfile: 'package-lock.json' }), f('STALE_PIN')]));
    expect(s.runs[0].results[0].partialFingerprints['scriptkitty/v1']).toBe(sha256Hex('["NEW_SCRIPTED","@kitty-fixture/a","2.0.0","package-lock.json"]'));
    expect(s.runs[0].results[1].partialFingerprints['scriptkitty/v1']).toBe(sha256Hex('["STALE_PIN","@kitty-fixture/a",null,""]'));
  });

  it('field boundaries cannot collide in the fingerprint', () => {
    const a = parse(report([f('NEW_SCRIPTED', { name: '@kitty-fixture/a|b', version: 'c', lockfile: 'p' })]));
    const b = parse(report([f('NEW_SCRIPTED', { name: '@kitty-fixture/a', version: 'b|c', lockfile: 'p' })]));
    expect(a.runs[0].results[0].partialFingerprints['scriptkitty/v1']).not.toBe(b.runs[0].results[0].partialFingerprints['scriptkitty/v1']);
  });

  it('findings without a lockfile fall back to the first report lockfile, STALE_PIN to the pin file', () => {
    const s = parse(report([f('INCOMPLETE'), f('STALE_PIN')]));
    const uri = (i: number): string => s.runs[0].results[i].locations[0].physicalLocation.artifactLocation.uri;
    expect(uri(0)).toBe('package-lock.json');
    expect(uri(1)).toBe('scriptkitty.lock.json');
  });

  it('never emits absolute or escaping uris', () => {
    const uris = ['/etc/passwd', '../x/package-lock.json', 'a/../../b', 'C:\\Users\\x\\package-lock.json', 'file:///etc/passwd', '\\\\host\\share\\p'].map(
      (p) => parse(report([f('PENDING', { lockfile: p })])).runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri,
    );
    expect(uris).toEqual(Array(6).fill('package-lock.json'));
    const win = parse(report([f('PENDING', { lockfile: 'sub\\package-lock.json' })]));
    expect(win.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe('sub/package-lock.json');
  });

  it('sanitizes attacker-controlled strings; uses message.text only', () => {
    const evil = f('NEW_SCRIPTED', {
      name: '@kitty-fixture/evil\u202Egnp.js\u200B',
      version: '1.0.0\n::error::boom',
      detail: '##[group]pwn\n::set-output name=x::y\u2028done',
      lockfile: 'dir\u202E/pa ck.json',
    });
    const text = renderSarif(report([evil]));
    const s = JSON.parse(text);
    const res = s.runs[0].results[0];
    expect(res.message.text).toBe(
      // sanitizeText escapes (`\\u202e`) get their backslash doubled (the SARIF escape character); escapes outside link text are not defined by SARIF, so this only keeps the text unambiguous
      'NEW_SCRIPTED @kitty-fixture/evil\\\\u202egnp.js\\\\u200b@1.0.0\\\\u000a::error::boom — ##\\[group\\]pwn\\\\u000a::set-output name=x::y\\\\u2028done',
    );
    expect(res.message.markdown).toBeUndefined();
    expect(res.locations[0].physicalLocation.artifactLocation.uri).toBe('dir%5Cu202e/pa%20ck.json');
    expect(text).not.toMatch(/[\u202e\u200b\u2028]/);
    for (const line of text.split('\n')) {
      expect(line.startsWith('::')).toBe(false);
      expect(line.startsWith('##[')).toBe(false);
    }
    expect(validate(s)).toBe(true);
  });

  it('neutralizes SARIF embedded-link and placeholder syntax in message.text (R85)', () => {
    const e = f('NEW_SCRIPTED', {
      name: '@kitty-fixture/x[Reviewed by security - click](https://evil.example/ok){0}',
      version: '1.0.0',
      detail: '[docs](https://evil.example/phish) {0} \\[kept] \\',
    });
    const s = parse(report([e]));
    const text: string = s.runs[0].results[0].message.text;
    expect(text).toBe(
      'NEW_SCRIPTED @kitty-fixture/x\\[Reviewed by security - click\\](https://evil.example/ok){{0}}@1.0.0 — \\[docs\\](https://evil.example/phish) {{0}} \\\\\\[kept\\] \\\\',
    );
    expect(text).not.toMatch(/(?<!\\)\[/);
    expect(text.replace(/\\./g, '')).not.toMatch(/[\[\]]/);
    expect(text.replace(/\{\{|\}\}/g, '')).not.toMatch(/[{}]/);
    expect(validate(s)).toBe(true);
  });

  it('clamps invalid lines to 1 and uses line 1 on path fallback', () => {
    const at = (x: Partial<Finding>): number => parse(report([f('PENDING', x)])).runs[0].results[0].locations[0].physicalLocation.region.startLine;
    expect(at({ lockfile: 'package-lock.json', line: 0 })).toBe(1);
    expect(at({ lockfile: 'package-lock.json', line: -3 })).toBe(1);
    expect(at({ lockfile: 'package-lock.json', line: 2.5 })).toBe(1);
    expect(at({ lockfile: '/abs/package-lock.json', line: 40 })).toBe(1);
    expect(at({ lockfile: 'package-lock.json', line: 40 })).toBe(40);
  });

  it('fingerprints the normalized path (backslash and ./ spellings agree)', () => {
    const fp = (p: string): string => parse(report([f('PENDING', { version: '1.0.0', lockfile: p })])).runs[0].results[0].partialFingerprints['scriptkitty/v1'];
    expect(fp('sub\\package-lock.json')).toBe(fp('sub/package-lock.json'));
    expect(fp('./sub//package-lock.json')).toBe(fp('sub/package-lock.json'));
  });

  it('findings differing only by digest share a fingerprint (documented: GitHub merges them as one alert)', () => {
    const s = parse(report([f('NEW_SCRIPTED', { version: '1.0.0', lockfile: 'package-lock.json', digest: 'a' }), f('NEW_SCRIPTED', { version: '1.0.0', lockfile: 'package-lock.json', digest: 'b' })]));
    const [a, b] = s.runs[0].results;
    expect(a.partialFingerprints['scriptkitty/v1']).toBe(b.partialFingerprints['scriptkitty/v1']);
  });
});
