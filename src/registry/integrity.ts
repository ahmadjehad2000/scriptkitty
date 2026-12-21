import { createHash, timingSafeEqual } from 'node:crypto';

const ALGOS = ['sha512', 'sha384', 'sha256', 'sha1'] as const; // strongest first
type Algo = (typeof ALGOS)[number];
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const WELL_FORMED = /(?:^|\s)(?:sha512|sha384|sha256|sha1)-[A-Za-z0-9+/]+={0,2}(?:\?\S*)?(?=\s|$)/;

/**
 * The digests an SRI string carries for each supported algorithm, as written (the text between `algo-` and any
 * `?options`), duplicates removed. A digest need not be valid base64 to count: npm's ssri reads `sha512-***` as a
 * digest too. Unknown algorithms are ignored.
 */
function digestsByAlgo(sri: string): Map<Algo, string[]> {
  const out = new Map<Algo, string[]>();
  for (const t of sri.split(/\s+/)) {
    if (t === '') continue;
    const algo = ALGOS.find((a) => t.startsWith(`${a}-`));
    if (algo === undefined) continue;
    const digest = t.slice(algo.length + 1).split('?')[0]!;
    const l = out.get(algo);
    if (l === undefined) out.set(algo, [digest]);
    else if (!l.includes(digest)) l.push(digest);
  }
  return out;
}

/**
 * C1 (R104): two or more distinct digests for one supported algorithm. Package managers accept any one of them
 * (npm's and pnpm's ssri), so such a string pins no bytes: a host can serve one tarball to the package manager and
 * another to scriptkitty, and both verify. It is never SRI here.
 */
export function sriConflict(sri: string | undefined): boolean {
  return conflictingAlgo(sri) !== undefined;
}

/** The first supported algorithm with two or more distinct digests in `sri`, if any (sriConflict). */
export function conflictingAlgo(sri: string | undefined): string | undefined {
  if (sri === undefined) return undefined;
  for (const [algo, l] of digestsByAlgo(sri)) if (l.length > 1) return algo;
  return undefined;
}

/**
 * Verify bytes against an SRI string (whitespace-separated `algo-base64[?opts]`).
 * C1 (R104): ALL-OF. Every token of every supported algorithm must be well-formed and match the bytes; a legitimate
 * multi-algorithm SRI hashes the same bytes, so it still verifies. Not SRI (hasSri) → false. Unknown algorithms are
 * ignored; no supported token means false.
 */
export function verifySri(bytes: Uint8Array, sri: string): boolean {
  if (!hasSri(sri)) return false;
  const byAlgo = digestsByAlgo(sri);
  for (const [algo, digests] of byAlgo) {
    const actual = createHash(algo).update(bytes).digest();
    for (const b64 of digests) {
      if (!B64.test(b64)) return false;
      const expected = Buffer.from(b64, 'base64');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
    }
  }
  return byAlgo.size > 0;
}

/**
 * An SRI string that pins bytes: at least one well-formed token of a supported algorithm, and (C1) no supported
 * algorithm with two distinct digests. What the engine (R59), the registry client and the manifest gate accept.
 */
export function hasSri(sri: string | undefined): boolean {
  return sri !== undefined && WELL_FORMED.test(sri) && !sriConflict(sri);
}
