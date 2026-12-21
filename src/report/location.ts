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
 * Where a finding is reported, as sanitized (R29/R40) posix path segments plus a line. A finding without a
 * usable lockfile is anchored to the report's first lockfile, since a code-scanning UI needs a location; a
 * STALE_PIN is about the pin file itself and is anchored there.
 */
export function findingLocation(f: Finding, r: Report): { segments: string[]; line: number } {
  const own = f.kind === 'STALE_PIN' ? undefined : f.lockfile;
  const first = r.lockfiles[0]?.path;
  const segs =
    (own !== undefined ? safeSegments(own) : undefined) ??
    (f.kind !== 'STALE_PIN' && first !== undefined ? safeSegments(first) : undefined) ??
    [PIN_FILENAME];
  return { segments: segs.map((s) => sanitizeText(s, 200)), line: f.line ?? 1 };
}

/** R83: hash of the canonical JSON array, so field boundaries cannot collide. `extra` disambiguates repeats. */
export function findingFingerprint(f: Finding, extra?: number): string {
  const parts: unknown[] = [f.kind, f.name, f.version ?? null, f.lockfile ?? ''];
  if (extra !== undefined) parts.push(extra);
  return sha256Hex(canonicalJson(parts));
}

/** `KIND name@version` with attacker-controlled parts sanitized. */
export function findingSubject(f: Finding): string {
  return `${sanitizeText(f.kind)} ${sanitizeText(f.name, 120)}${f.version !== undefined ? `@${sanitizeText(f.version, 120)}` : ''}`;
}
