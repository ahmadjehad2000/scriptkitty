import type { Finding, Report } from '../core/model.js';
import { sanitizeText } from './sanitize.js';

const RESET = '\u001b[0m';
const COLORS: Record<string, string> = {
  high: '\u001b[31m',
  warn: '\u001b[33m',
  info: '\u001b[36m',
};

const clip = (s: string): string => sanitizeText(s, 120);

/** Counts are fixed text; only the attacker-controlled name and versions are clipped (via `fmt`). */
export function summaryLine(r: Report, fmt: (s: string) => string = clip): string {
  const s = r.summary;
  const first = r.findings.find((f) => f.kind === 'CHANGED_APPROVED');
  let changed = `${s.changed} changed since approval`;
  if (first) {
    const ver =
      first.fromVersion !== undefined && first.version !== undefined
        ? ` ${fmt(first.fromVersion)}→${fmt(first.version)}`
        : '';
    changed += ` (${fmt(first.name)}${ver})`;
  }
  return `🐱 ${s.deps} deps · ${s.scripted} run install scripts · ${changed} · ${s.new} new · ${s.unverifiable} unverifiable`;
}

function findingLine(f: Finding, color: boolean): string {
  let head = `${sanitizeText(f.severity.toUpperCase())} ${sanitizeText(f.kind)}`;
  if (color) head = `${COLORS[f.severity] ?? ''}${head}${RESET}`;
  let subject = sanitizeText(f.name);
  if (f.version !== undefined) subject += `@${sanitizeText(f.version)}`;
  if (f.fromVersion !== undefined) subject += ` (from ${sanitizeText(f.fromVersion)})`;
  return `${head} ${subject} — ${sanitizeText(f.detail)}`;
}

/** R29: a line a CI runner would read as a workflow command (`::`, `##[`) is prefixed with `> `. */
export function guardLine(line: string): string {
  return line.startsWith('::') || line.startsWith('##[') ? `> ${line}` : line;
}

export function renderText(r: Report, o: { color: boolean }): string {
  const lines = [summaryLine(r), ...r.findings.map((f) => findingLine(f, o.color))];
  if (r.lockfiles.some((l) => l.pm === 'yarn-classic')) {
    lines.push('note: Yarn 1 runs every install script; scriptkitty can report but not prevent them');
  }
  return lines.map(guardLine).join('\n') + '\n';
}
