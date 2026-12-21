import type { Report } from '../core/model.js';
import { SEVERITY } from '../core/model.js';
import { defang, findingFingerprint, findingLocation, findingSubject } from './location.js';
import { sanitizeText } from './sanitize.js';

const LEVEL = { high: 'critical', warn: 'minor', info: 'info' } as const;

/** GitLab Code Quality report. Attacker-controlled strings are sanitized (R29/R40); fingerprints are unique per report (R83). */
export function renderGitlab(r: Report): string {
  const seen = new Map<string, number>();
  const out = r.findings.map((f) => {
    let fingerprint = findingFingerprint(f);
    // GitLab drops duplicate fingerprints, so a repeat (e.g. same package on two lines) gets an occurrence index.
    const n = seen.get(fingerprint) ?? 0;
    seen.set(fingerprint, n + 1);
    if (n > 0) fingerprint = findingFingerprint(f, n);
    const loc = findingLocation(f, r);
    return {
      description: defang(`${findingSubject(f)}: ${sanitizeText(f.detail)}`),
      check_name: f.kind,
      fingerprint,
      severity: LEVEL[SEVERITY[f.kind]],
      location: { path: loc.segments.join('/'), lines: { begin: loc.line } },
    };
  });
  return JSON.stringify(out, null, 2) + '\n';
}
