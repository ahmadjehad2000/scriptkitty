import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LockfileError } from '../../src/lockfiles/types.js';
import { parseJsonc } from '../../src/util/jsonc.js';

// Properties of the strict JSONC reader (R61). The real-Bun differential lives in bun.diff.fuzz.test.ts.

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Separators parseJsonc (and Bun) read as nothing: JSON whitespace and comments without U+2028/U+2029. */
const SEP = fc.array(
  fc.constantFrom(' ', '\t', '\n', '\r', '\r\n', '/* c */', '/* // */', '/**/', '// c\n', '// /* \r', '/* a\n* b */'),
  { maxLength: 3 },
);

/** A string literal for `s`, with characters randomly \u-escaped (both readers decode them the same way). */
function literal(s: string, escape: boolean[]): string {
  let out = '"';
  let k = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    const esc = escape[k++ % Math.max(escape.length, 1)] === true;
    if (code > 0xffff) out += esc ? `\\u${(0xd800 + ((code - 0x10000) >> 10)).toString(16)}\\u${(0xdc00 + ((code - 0x10000) & 0x3ff)).toString(16)}` : ch;
    else if (esc || code < 0x20 || ch === '"' || ch === '\\') out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return `${out}"`;
}

/** Serialize with random separators, trailing commas and escapes drawn from `r`. */
function serialize(v: Json, r: () => { sep: string; trailing: boolean; escape: boolean[] }): string {
  const s = r();
  if (v === null || typeof v === 'boolean' || typeof v === 'number') return `${s.sep}${JSON.stringify(v)}${s.sep}`;
  if (typeof v === 'string') return `${s.sep}${literal(v, s.escape)}${s.sep}`;
  if (Array.isArray(v)) {
    const items = v.map((x) => serialize(x, r));
    return `${s.sep}[${items.join(',')}${items.length > 0 && s.trailing ? ',' : ''}${s.sep}]${s.sep}`;
  }
  const items = Object.entries(v).map(([k, x]) => `${s.sep}${literal(k, s.escape)}${s.sep}:${serialize(x, r)}`);
  return `${s.sep}{${items.join(',')}${items.length > 0 && s.trailing ? ',' : ''}${s.sep}}${s.sep}`;
}

const formatting = fc.array(fc.record({ sep: SEP.map((a) => a.join('')), trailing: fc.boolean(), escape: fc.array(fc.boolean(), { maxLength: 8 }) }), { minLength: 1, maxLength: 64 });
const json = fc.jsonValue({ maxDepth: 5 }).map((v) => JSON.parse(JSON.stringify(v)) as Json);

/** m2: the text must be refused with a LockfileError; a successful parse fails the test. */
const mustBeLockfileError = (text: string): void => {
  let parsed: unknown;
  try {
    parsed = parseJsonc(text);
  } catch (e) {
    expect(e).toBeInstanceOf(LockfileError);
    return;
  }
  expect.fail(`parsed, but must be refused: ${JSON.stringify(text)} -> ${JSON.stringify(parsed)}`);
};

describe('parseJsonc properties', () => {
  it('m2: the refusal helper fails on a text that parses', () => {
    expect(() => mustBeLockfileError('{}')).toThrow(/must be refused/);
    expect(() => mustBeLockfileError('{,}')).not.toThrow();
  });

  it('reads every JSON value back from any formatting with comments, trailing commas and \\u escapes', async () => {
    await fc.assert(
      fc.property(json, formatting, (v, choices) => {
        let k = 0;
        const text = serialize(v, () => choices[k++ % choices.length]!);
        expect(JSON.parse(JSON.stringify(parseJsonc(text)))).toEqual(v);
      }),
      { numRuns: 2000 },
    );
  });

  it('agrees with JSON.parse on everything JSON.stringify writes', async () => {
    await fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 6 }), (v) => {
        const text = JSON.stringify(v, null, 2);
        expect(JSON.stringify(parseJsonc(text))).toBe(JSON.stringify(JSON.parse(text)));
      }),
      { numRuns: 2000 },
    );
  });

  it('refuses a duplicate key anywhere, however it is spelled', async () => {
    await fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 6 }), fc.jsonValue({ maxDepth: 2 }), { minKeys: 1, maxKeys: 5 }), fc.nat(), fc.boolean(), (obj, pick, nest) => {
        const keys = Object.keys(obj);
        const dup = keys[pick % keys.length]!;
        const body = keys.map((k) => `${JSON.stringify(k)}: ${JSON.stringify(obj[k])}`);
        body.splice(pick % (body.length + 1), 0, `${literal(dup, [true, false])}: 0`);
        const text = nest ? `{"outer": [1, {${body.join(', ')}}]}` : `{${body.join(', ')}}`;
        expect(() => parseJsonc(text)).toThrow(LockfileError);
      }),
      { numRuns: 1000 },
    );
  });

  it('throws only LockfileError on arbitrary input, and anything it accepts round-trips', async () => {
    const soup = fc
      .array(
        fc.constantFrom('{', '}', '[', ']', ',', ':', '"', '\\', '/', '*', '//', '/*', '*/', ' ', '\n', '\r', '\u2028', '\ufeff', 'a', '1', '-', 'e', '.', 'true', 'null', '"k"', '\\u00', '\\ud800', 'x'),
        { maxLength: 40 },
      )
      .map((a) => a.join(''));
    await fc.assert(
      fc.property(fc.oneof(soup, fc.string({ maxLength: 60, unit: 'binary' })), (text) => {
        let v: unknown;
        try {
          v = parseJsonc(text);
        } catch (e) {
          expect(e).toBeInstanceOf(LockfileError);
          return;
        }
        expect(JSON.stringify(parseJsonc(JSON.stringify(v)))).toBe(JSON.stringify(v));
      }),
      { numRuns: 5000 },
    );
  });

  it('stays linear on long adversarial inputs', () => {
    const cases = [
      '['.repeat(1_000_000),
      `{${'"a":1,'.repeat(200_000)}`,
      `"${'\\'.repeat(1_000_001)}`,
      `${'/*'.repeat(500_000)}`,
      `${'// x\r'.repeat(200_000)}{}}`, // m2: was `{}` after the comments, which parses: now refused after the same scan
      `{${Array.from({ length: 100_000 }, (_, k) => `"k${k}":"${'v'.repeat(10)}"`).join(',')},"k0":1}`,
    ];
    const t0 = performance.now();
    for (const c of cases) mustBeLockfileError(c);
    // R110: local max 309 ms (Node) / 145 ms (Bun); ceiling 4000 ms = 13x. A quadratic scan of 1e6 chars is 1e12 steps, 500 s+.
    expect(performance.now() - t0).toBeLessThan(4000);
  }, 60_000);
});
