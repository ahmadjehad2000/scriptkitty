import type { Report } from '../core/model.js';
import { codeSpan, escapeMd } from './sanitize.js';
import { BERRY_NOTE, DENO_NOTE, summaryLine } from './text.js';

export { escapeMd };

export function renderMarkdown(r: Report, o?: { pinFileChanged?: boolean }): string {
  const pinChanged = o?.pinFileChanged ?? r.meta?.pinFileChanged ?? false;
  const out: string[] = ['<!-- scriptkitty -->', '', summaryLine(r, (x) => escapeMd(x, 120)), ''];
  if (pinChanged) {
    out.push('⚠️ scriptkitty.lock.json changed in this PR — review approvals', '');
  }
  if (r.findings.length === 0) {
    out.push('No install-script findings.');
  } else {
    for (const f of r.findings) {
      let subject = codeSpan(f.version !== undefined ? `${f.name}@${f.version}` : f.name);
      if (f.fromVersion !== undefined) subject += ` (from ${codeSpan(f.fromVersion)})`;
      let line = `- **${escapeMd(f.severity.toUpperCase())}** ${codeSpan(f.kind)} ${subject} — ${escapeMd(f.detail)}`;
      if (f.lockfile !== undefined) {
        const loc = f.line !== undefined ? `${f.lockfile}:${f.line}` : f.lockfile;
        line += ` (${codeSpan(loc)})`;
      }
      out.push(line);
    }
  }
  if (r.lockfiles.some((l) => l.pm === 'yarn-classic')) {
    out.push('', escapeMd('note: Yarn 1 runs every install script; scriptkitty can report but not prevent them'));
  }
  if (r.lockfiles.some((l) => l.pm === 'yarn-berry')) out.push('', escapeMd(BERRY_NOTE));
  if (r.lockfiles.some((l) => l.pm === 'deno')) out.push('', escapeMd(DENO_NOTE));
  return out.join('\n') + '\n';
}
