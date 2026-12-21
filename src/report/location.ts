import { PIN_FILENAME } from '../core/pins.js';
import { canonicalJson, sha256Hex } from '../core/canonical.js';
import type { Finding, Report } from '../core/model.js';
import { sanitizeText } from './sanitize.js';

const SCHEME_OR_DRIVE_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * A lockfile path as safe posix segments, or undefined when it is not a plain relative path: absolute, a URL
 * or drive path, empty, or one that climbs out of the repository with `..`.
 */
function safeSegments(p: string): string[] | undefined {
  const posix = p.replace(/\\/g, '/');
  if (posix.startsWith('/') || SCHEME_OR_DRIVE_RE.test(posix)) return undefined;
  const parts = posix.split('/').filter((s) => s !== '' && s !== '.');
  if (parts.length === 0 || parts.includes('..')) return undefined;
  return parts;
}

/**
 * Where a finding is reported (sanitized posix segments plus a line >= 1). Without a usable lockfile it is anchored
 * to the report's first lockfile; STALE_PIN is about the pin file and is anchored there.
 */
export function findingLocation(f: Finding, r: Report): { segments: string[]; line: number } {
  const own = f.kind === 'STALE_PIN' || f.lockfile === undefined ? undefined : safeSegments(f.lockfile);
  const first = f.kind !== 'STALE_PIN' && r.lockfiles[0] !== undefined ? safeSegments(r.lockfiles[0].path) : undefined;
  const segs = own ?? first ?? [PIN_FILENAME];
  // The line belongs to the finding's own lockfile; on a fallback path it would point at the wrong file.
  const line = own !== undefined && f.line !== undefined && Number.isInteger(f.line) && f.line >= 1 ? f.line : 1;
  return { segments: segs.map((s) => sanitizeText(s, 200)), line };
}

/**
 * R83: hash of the canonical JSON array, so field boundaries cannot collide. The path is the normalized posix
 * path shown in the location (a raw spelling only when it is not a usable path). `extra` disambiguates repeats.
 * `digest` is deliberately not part of it: findings that differ only by digest are one alert.
 */
export function findingFingerprint(f: Finding, extra?: number): string {
  const path = f.lockfile === undefined ? '' : (safeSegments(f.lockfile)?.join('/') ?? f.lockfile);
  const parts: unknown[] = [f.kind, f.name, f.version ?? null, path];
  if (extra !== undefined) parts.push(extra);
  return sha256Hex(canonicalJson(parts));
}

/**
 * R85: SARIF message.text supports `[text](uri)` links and `{n}` placeholders. After sanitizeText, escape the
 * backslash (the SARIF escape character), `[` and `]`, and double literal braces.
 */
export function sarifText(s: string): string {
  return s.replace(/[\\[\]]/g, (c) => `\\${c}`).replace(/[{}]/g, (c) => c + c);
}

/** R85: for GitLab descriptions, which a UI may render as markdown/HTML, `[ ] < >` become `\uXXXX` escapes. */
export function defang(s: string): string {
  return s.replace(/[[\]<>]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** `KIND name@version` with attacker-controlled parts sanitized. */
export function findingSubject(f: Finding): string {
  return `${sanitizeText(f.kind)} ${sanitizeText(f.name, 120)}${f.version !== undefined ? `@${sanitizeText(f.version, 120)}` : ''}`;
}
