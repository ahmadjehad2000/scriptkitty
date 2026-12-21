import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/core/canonical.js';
import { SEVERITY } from '../../src/core/model.js';
import type { Finding, FindingKind, Report } from '../../src/core/model.js';
import { renderGitlab } from '../../src/report/gitlab.js';

function f(kind: FindingKind, extra: Partial<Finding> = {}): Finding {
  return { kind, severity: SEVERITY[kind], name: '@kitty-fixture/a', detail: 'd', ...extra };
}

function report(findings: Finding[]): Report {
  return {
    schemaVersion: 1,
    tool: { name: 'scriptkitty', version: '0.1.1' },
    lockfiles: [{ path: 'package-lock.json', pm: 'npm' }],
    summary: { deps: 1, scripted: 1, changed: 0, new: 0, unverifiable: 0, pending: 0, incomplete: 0 },
    findings,
  };
}

const parse = (r: Report): any[] => JSON.parse(renderGitlab(r));

describe('gitlab code quality', () => {
  it('empty report is an empty array', () => {
    expect(renderGitlab(report([]))).toBe('[]\n');
  });

  it('maps findings to the code quality shape (exact)', () => {
    const out = parse(
      report([
        f('CHANGED_APPROVED', { version: '1.0.1', fromVersion: '1.0.0', detail: 'postinstall changed', lockfile: 'package-lock.json', line: 12 }),
        f('PENDING', { version: '2.0.0', lockfile: 'sub/package-lock.json' }),
        f('STALE_PIN'),
      ]),
    );
    expect(out).toEqual([
      {
        description: 'CHANGED_APPROVED @kitty-fixture/a@1.0.1: postinstall changed',
        check_name: 'CHANGED_APPROVED',
        fingerprint: sha256Hex('["CHANGED_APPROVED","@kitty-fixture/a","1.0.1","package-lock.json"]'),
        severity: 'critical',
        location: { path: 'package-lock.json', lines: { begin: 12 } },
      },
      {
        description: 'PENDING @kitty-fixture/a@2.0.0: d',
        check_name: 'PENDING',
        fingerprint: sha256Hex('["PENDING","@kitty-fixture/a","2.0.0","sub/package-lock.json"]'),
        severity: 'minor',
        location: { path: 'sub/package-lock.json', lines: { begin: 1 } },
      },
      {
        description: 'STALE_PIN @kitty-fixture/a: d',
        check_name: 'STALE_PIN',
        fingerprint: sha256Hex('["STALE_PIN","@kitty-fixture/a",null,""]'),
        severity: 'info',
        location: { path: 'scriptkitty.lock.json', lines: { begin: 1 } },
      },
    ]);
  });

  it('fingerprints are unique even when findings differ only in lockfile path or are exact duplicates', () => {
    const out = parse(
      report([
        f('NEW_SCRIPTED', { version: '1.0.0', lockfile: 'a/package-lock.json' }),
        f('NEW_SCRIPTED', { version: '1.0.0', lockfile: 'b/package-lock.json' }),
        f('NEW_SCRIPTED', { version: '1.0.0', lockfile: 'b/package-lock.json', line: 9 }),
      ]),
    );
    const fps = out.map((x) => x.fingerprint);
    expect(new Set(fps).size).toBe(3);
    expect(fps[0]).not.toBe(fps[1]);
  });

  it('field boundaries cannot collide in the fingerprint', () => {
    const [a, b] = [
      parse(report([f('NEW_SCRIPTED', { name: '@kitty-fixture/a|b', version: 'c', lockfile: 'p' })]))[0],
      parse(report([f('NEW_SCRIPTED', { name: '@kitty-fixture/a', version: 'b|c', lockfile: 'p' })]))[0],
    ];
    expect(a.fingerprint).not.toBe(b.fingerprint);
  });

  it('never emits absolute or escaping paths', () => {
    for (const p of ['/etc/passwd', '../x/package-lock.json', 'a/../../b', 'C:\\x\\package-lock.json']) {
      expect(parse(report([f('PENDING', { lockfile: p })]))[0].location.path).toBe('package-lock.json');
    }
    expect(parse(report([f('PENDING', { lockfile: 'sub\\package-lock.json' })]))[0].location.path).toBe('sub/package-lock.json');
  });

  it('sanitizes attacker-controlled strings', () => {
    const text = renderGitlab(
      report([
        f('NEW_SCRIPTED', {
          name: '@kitty-fixture/evil\u202Egnp.js\u200B',
          version: '1.0.0\n::error::boom',
          detail: '##[group]pwn\n::set-output name=x::y\u2028done',
          lockfile: 'dir\u202E/pa ck.json',
        }),
      ]),
    );
    const o = JSON.parse(text)[0];
    expect(o.description).toBe(
      'NEW_SCRIPTED @kitty-fixture/evil\\u202egnp.js\\u200b@1.0.0\\u000a::error::boom: ##\\u005bgroup\\u005dpwn\\u000a::set-output name=x::y\\u2028done',
    );
    expect(o.location.path).toBe('dir\\u202e/pa ck.json');
    expect(text).not.toMatch(/[\u202e\u200b\u2028]/);
    for (const line of text.split('\n')) {
      expect(line.startsWith('::')).toBe(false);
      expect(line.startsWith('##[')).toBe(false);
    }
  });

  it('defangs brackets and angle brackets in the description (R85)', () => {
    const o = parse(report([f('NEW_SCRIPTED', { name: '@kitty-fixture/x[click](https://evil.example/ok)<img src=x>', version: '1.0.0', detail: '[a](b) <b>' })]))[0];
    expect(o.description).toBe('NEW_SCRIPTED @kitty-fixture/x\\u005bclick\\u005d(https://evil.example/ok)\\u003cimg src=x\\u003e@1.0.0: \\u005ba\\u005d(b) \\u003cb\\u003e');
    expect(o.description).not.toMatch(/[\[\]<>]/);
  });

  it('clamps invalid lines to 1 and fingerprints the normalized path', () => {
    const o = parse(report([f('PENDING', { version: '1', lockfile: 'a\\package-lock.json', line: 0 }), f('PENDING', { version: '1', lockfile: 'a/package-lock.json', line: 4 })]));
    expect(o[0].location.lines.begin).toBe(1);
    expect(o[1].location.lines.begin).toBe(4);
    expect(o[0].fingerprint).not.toBe(o[1].fingerprint); // same normalized key: second is disambiguated, never dropped
    expect(o[0].fingerprint).toBe(sha256Hex('["PENDING","@kitty-fixture/a","1","a/package-lock.json"]'));
  });
});
