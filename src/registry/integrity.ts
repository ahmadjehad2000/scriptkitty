import { createHash, timingSafeEqual } from 'node:crypto';

type Algo = 'sha512' | 'sha384' | 'sha256' | 'sha1';
/**
 * R105: the only token form scriptkitty accepts. npm's ssri 12 reads far more: any lower-case algorithm Node can hash
 * (picking the strongest, and sha224, md5 or sha3 rank around these), `?options` (dropped, the digest kept), and it
 * silently drops tokens it cannot parse (an upper-case `SHA512-`). Any token outside this form could be one ssri
 * checks and scriptkitty does not, so it makes the whole value no SRI.
 */
const TOKEN = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})$/;

const tokensOf = (sri: string): string[] => sri.split(/[ \t\n\r\f\v]+/).filter((t) => t !== '');

/**
 * Every token of `sri` as (algorithm, digest), duplicates of the same digest dropped; undefined when any token is not
 * strictly `sha512|sha384|sha256|sha1-<base64>` (R105) or there is none.
 */
function strictDigests(sri: string): Map<Algo, string[]> | undefined {
  const out = new Map<Algo, string[]>();
  const tokens = tokensOf(sri);
  if (tokens.length === 0) return undefined;
  for (const t of tokens) {
    const m = TOKEN.exec(t);
    if (m === null) return undefined;
    const algo = m[1] as Algo;
    const l = out.get(algo);
    if (l === undefined) out.set(algo, [m[2]!]);
    else if (!l.includes(m[2]!)) l.push(m[2]!);
  }
  return out;
}

/**
 * C1 (R104): the first supported algorithm with two or more distinct digests in `sri`, if any. Package managers
 * accept any of them (npm's and pnpm's ssri), so such a string pins no bytes. A digest need not be valid base64 to
 * count, and `?options` are ignored, as ssri reads them.
 */
export function conflictingAlgo(sri: string | undefined): string | undefined {
  if (sri === undefined) return undefined;
  const seen = new Map<string, Set<string>>();
  for (const t of tokensOf(sri)) {
    const m = /^(sha512|sha384|sha256|sha1)-([^?]+)/.exec(t);
    if (m === null) continue;
    const s = seen.get(m[1]!) ?? new Set<string>();
    s.add(m[2]!);
    seen.set(m[1]!, s);
    if (s.size > 1) return m[1]!;
  }
  return undefined;
}

/** C1: two or more distinct digests for one supported algorithm (conflictingAlgo). */
export function sriConflict(sri: string | undefined): boolean {
  return conflictingAlgo(sri) !== undefined;
}

/**
 * An SRI string that pins bytes, the only kind scriptkitty trusts (engine R59, the registry client, the manifest
 * gate, the cache): every whitespace-separated token strictly `sha512|sha384|sha256|sha1-<base64>` (R105: exact
 * case, no options, no other algorithm), at least one token, and (C1) one distinct digest per algorithm.
 */
export function hasSri(sri: string | undefined): boolean {
  if (sri === undefined) return false;
  const d = strictDigests(sri);
  return d !== undefined && [...d.values()].every((l) => l.length === 1);
}

/**
 * Verify bytes against an SRI string. C1 (R104): ALL-OF, every token must match the bytes; a legitimate
 * multi-algorithm SRI hashes the same bytes, so it still verifies. Not SRI (hasSri, R105) → false.
 */
export function verifySri(bytes: Uint8Array, sri: string): boolean {
  if (!hasSri(sri)) return false;
  for (const [algo, [b64]] of strictDigests(sri)!) {
    const actual = createHash(algo).update(bytes).digest();
    const expected = Buffer.from(b64!, 'base64');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
  }
  return true;
}

/** R105: why `sri` is not SRI, for messages; undefined when it is. The first offending token is clipped. */
export function sriProblem(sri: string | undefined): string | undefined {
  if (sri === undefined || tokensOf(sri).length === 0) return 'no integrity';
  const algo = conflictingAlgo(sri);
  if (algo !== undefined) return `more than one ${algo} digest`;
  const bad = tokensOf(sri).find((t) => !TOKEN.test(t));
  if (bad !== undefined) return `a token that is not a plain sha512, sha384, sha256 or sha1 SRI (${bad.length > 40 ? `${bad.slice(0, 40)}...` : bad})`;
  return undefined;
}
