import { createHash, timingSafeEqual } from 'node:crypto';

const ALGOS = ['sha512', 'sha384', 'sha256', 'sha1'] as const; // strongest first
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Verify bytes against an SRI string (whitespace-separated `algo-base64[?opts]`).
 * The strongest supported algorithm present decides; any of its tokens may match.
 * Unknown algorithms are ignored; no supported token means false.
 */
export function verifySri(bytes: Uint8Array, sri: string): boolean {
  const tokens = sri.split(/\s+/).filter((t) => t !== '');
  for (const algo of ALGOS) {
    const prefix = `${algo}-`;
    const mine = tokens.filter((t) => t.startsWith(prefix));
    if (mine.length === 0) continue;
    const actual = createHash(algo).update(bytes).digest();
    let ok = false;
    for (const t of mine) {
      const b64 = t.slice(prefix.length).split('?')[0]!;
      if (!B64.test(b64)) continue;
      const expected = Buffer.from(b64, 'base64');
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) ok = true;
    }
    return ok;
  }
  return false;
}

/** An SRI string with at least one token of a supported algorithm: what package managers and verifySri check. */
export function hasSri(sri: string | undefined): boolean {
  return sri !== undefined && /(?:^|\s)(?:sha512|sha384|sha256|sha1)-[A-Za-z0-9+/]+={0,2}(?:\?\S*)?(?=\s|$)/.test(sri);
}
