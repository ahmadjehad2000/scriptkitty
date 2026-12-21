import type { FindingKind, Report } from '../core/model.js';
import { SEVERITY } from '../core/model.js';
import { findingFingerprint, findingLocation, findingSubject, sarifText } from './location.js';
import { sanitizeText } from './sanitize.js';

const HELP_URI = 'https://github.com/ahmadjehad2000/scriptkitty#what-it-flags-on-every-pr';

const RULES: Record<FindingKind, string> = {
  CHANGED_APPROVED: "An approved package's install-time code changed",
  NEW_SCRIPTED: 'A new dependency brings an install script',
  UNVERIFIABLE: "git / tarball / file / patched source, or a fetch scriptkitty can't vouch for",
  PENDING: 'Scripted package that nobody has reviewed yet',
  PM_APPROVED_UNPINNED: 'The package manager approves this install script but no scriptkitty pin covers it',
  STALE_PIN: 'A pin names a package that is no longer in the lockfile',
  INCOMPLETE: 'Install scripts could not be fully analysed for this package',
};
const KINDS = Object.keys(RULES) as FindingKind[];
const LEVEL = { high: 'error', warn: 'warning', info: 'note' } as const;

/** SARIF 2.1.0. Attacker-controlled strings go through sanitizeText (R29/R40) and only `message.text` is used. */
export function renderSarif(r: Report): string {
  const results = r.findings.map((f) => {
    const loc = findingLocation(f, r);
    const uri = loc.segments
      .map((s) => encodeURIComponent(s).replace(/%40/g, '@'))
      .join('/');
    return {
      ruleId: f.kind,
      ruleIndex: KINDS.indexOf(f.kind),
      level: LEVEL[SEVERITY[f.kind]],
      message: { text: sarifText(`${findingSubject(f)} — ${sanitizeText(f.detail)}`) },
      locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: loc.line } } }],
      partialFingerprints: { 'scriptkitty/v1': findingFingerprint(f) },
    };
  });
  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'scriptkitty',
            version: sanitizeText(r.tool.version, 40),
            informationUri: 'https://github.com/ahmadjehad2000/scriptkitty',
            rules: KINDS.map((k) => ({
              id: k,
              shortDescription: { text: RULES[k] },
              helpUri: HELP_URI,
              defaultConfiguration: { level: LEVEL[SEVERITY[k]] },
            })),
          },
        },
        results,
      },
    ],
  };
  return JSON.stringify(sarif, null, 2) + '\n';
}
