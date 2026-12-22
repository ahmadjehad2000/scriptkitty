import { describe, expect, it } from 'vitest';
import { LockfileError } from '../../src/lockfiles/types.js';
import { parseJsonc } from '../../src/util/jsonc.js';

// R61: what Bun 1.4.4's bun.lock reader does with each form was observed with real `bun install
// --frozen-lockfile` / `bun pm ls` runs (task-17 report, "JSONC"): every input parseJsonc accepts, Bun reads to
// the same value; anything Bun refuses, or reads differently, or that only Bun's lenient JS lexer accepts, is a
// LockfileError here.

const bad = (text: string, re?: RegExp): void => {
  let e: unknown;
  try {
    parseJsonc(text);
  } catch (x) {
    e = x;
  }
  expect(e, JSON.stringify(text)).toBeInstanceOf(LockfileError);
  if (re) expect((e as Error).message).toMatch(re);
  for (const l of (e as Error).message.split('\n')) expect(l.startsWith('::') || l.startsWith('##[')).toBe(false);
};

describe('parseJsonc', () => {
  it('reads plain JSON exactly as JSON.parse does', () => {
    for (const t of ['{}', '[]', '"x"', '0', '-1.5e3', 'true', 'false', 'null', '{"a":[1,{"b":"c\\n\\u00e9\\/"}],"d":null}']) {
      expect(parseJsonc(t)).toEqual(JSON.parse(t));
    }
  });

  it('skips // and /* */ comments between tokens (bun: lc_term_*, comment_block, comment_key_colon, comment_*_root)', () => {
    const doc = '/* a */ // b\n{ // c\r"k" /* d */ : /* e */ [1, // f\r\n2] /* g */ } // h';
    expect(parseJsonc(doc)).toEqual({ k: [1, 2] });
    expect(parseJsonc('{"k": 1} /* end */')).toEqual({ k: 1 });
    expect(parseJsonc('{"k": /* a * / ** */ 1}')).toEqual({ k: 1 });
    expect(parseJsonc('{"k": /* a /* b */ 1}')).toEqual({ k: 1 });
  });

  it('keeps comment-like text inside strings (bun: comment_in_string)', () => {
    expect(parseJsonc('{"k": "a // b /* c */"}')).toEqual({ k: 'a // b /* c */' });
  });

  it('accepts one trailing comma before ] or } (bun writes them)', () => {
    expect(parseJsonc('{"a": [1, 2,], "b": {"c": 1,},}')).toEqual({ a: [1, 2], b: { c: 1 } });
  });

  it('accepts a leading BOM and CR, LF, CRLF as whitespace (bun: bom, crlf, lonecr)', () => {
    expect(parseJsonc('\ufeff{"a":\r1,\r\n"b":\n2}')).toEqual({ a: 1, b: 2 });
  });

  it('decodes \\u escapes in keys and values (bun: u_escape_key)', () => {
    expect(parseJsonc('{"@kitty-fixture/\\u0061": "\\u0062"}')).toEqual({ '@kitty-fixture/a': 'b' });
    expect(parseJsonc('"\\ud83d\\ude00"')).toBe('\u{1f600}');
  });

  it('returns null-prototype objects; __proto__ is an ordinary own key (bun: proto_key)', () => {
    const v = parseJsonc('{"__proto__": {"x": 1}, "constructor": 2}') as Record<string, unknown>;
    expect(Object.getPrototypeOf(v)).toBeNull();
    expect(Object.keys(v)).toEqual(['__proto__', 'constructor']);
    expect(Object.getPrototypeOf(v['__proto__'])).toBeNull();
    expect((v['__proto__'] as Record<string, unknown>)['x']).toBe(1);
  });

  it('refuses duplicate keys at any depth (bun: dup_pkg_key_*, dup_top_key, dup_in_meta)', () => {
    bad('{"a": 1, "a": 2}', /duplicate key "a"/);
    bad('{"x": {"a": 1, "b": {"c": 1, "c": 1}}}', /duplicate key "c"/);
    bad('{"a": 1, "\\u0061": 2}', /duplicate key "a"/);
    bad('[{"k": 1}, {"k": 1, "k": 1}]', /duplicate key/);
  });

  it('refuses comma forms bun refuses (bun: double_comma, leading_comma)', () => {
    for (const t of ['[1,,2]', '[,1]', '{,"a":1}', '{"a":1,,}', '[1,,]', '{"a":1}{', '[1 2]', '{"a" 1}', '{"a":}', '{:1}']) bad(t);
  });

  it('refuses # comments and an unterminated block comment (bun: hash_comment, unterminated_block)', () => {
    bad('{"a": 1 # c\n}');
    bad('{"a": 1} /* x', /comment/);
    bad('{"a": 1 /');
  });

  it('refuses what only a JS lexer reads: single quotes, bare keys, JS escapes (bun: single_quotes, unquoted_key, esc_x)', () => {
    bad("{'a': 1}");
    bad("{\"a\": 'x'}");
    bad('{a: 1}');
    for (const esc of ['\\x61', "\\'", '\\v', '\\0', '\\u{61}', '\\\n', '\\a', '\\u00g0', '\\u00']) bad(`"x${esc}"`, /escape|string/);
  });

  it('refuses raw control characters in strings (bun: raw_tab_in_string, raw_nl_in_string)', () => {
    for (const c of ['\t', '\n', '\r', '\u0000', '\u001f']) bad(`"a${c}b"`);
    expect(parseJsonc('"a\\u0000b"')).toBe('a\u0000b');
  });

  it('refuses lone surrogate escapes (bun: lone_surrogate)', () => {
    for (const t of ['"\\ud800"', '"\\udc00"', '"\\ud800x"', '"\\ud800\\u0041"']) bad(t, /surrogate/);
  });

  it('refuses number forms outside the JSON grammar (bun reads 0x2 and 2e0; plus_number, infinity)', () => {
    for (const t of ['0x2', '+2', 'Infinity', '-Infinity', 'NaN', '01', '1.', '.5', '1e', '-', '2.0.0', 'tru', 'nul']) bad(t);
  });

  it('refuses whitespace JSON does not have (bun: ws_vt, ws_ff, ws_nbsp, ws_u2028; BOM after offset 0)', () => {
    for (const w of ['\u000b', '\u000c', '\u00a0', '\u2028', '\u2029', '\ufeff', '\u0085']) bad(`{"a":${w}1}`);
    bad('// c\n\ufeff{}');
  });

  it('refuses a // comment containing U+2028 or U+2029, which ends the comment for bun only (bun: lc_term_u2028)', () => {
    bad('{"a": 1, // c\u2028"b": 2\n}', /comment/);
    bad('{"a": 1, // c\u2029"b": 2\n}', /comment/);
    // U+0085 does not end a bun line comment: still only comment text
    expect(parseJsonc('{"a": 1 // c\u0085"b": 2\n}')).toEqual({ a: 1 });
  });

  it('refuses content after the root value, which bun ignores (bun: trailing_garbage, two_docs)', () => {
    bad('{} x', /after/);
    bad('{}{}', /after/);
    bad('', /empty|unexpected/i);
    bad('   // only a comment\n');
  });

  it('refuses U+FFFD anywhere (a decoding of invalid UTF-8 bun may read as other bytes)', () => {
    bad('{"a": "\ufffd"}', /U\+FFFD/);
    bad('{"a": 1} // \ufffd', /U\+FFFD/);
  });

  it('refuses nesting deeper than 64 levels without overflowing the stack', () => {
    expect(parseJsonc('['.repeat(64) + ']'.repeat(64))).toBeDefined();
    bad('['.repeat(65) + ']'.repeat(65), /deep/);
    bad('['.repeat(200_000), /deep/);
  });

  it('error messages quote and clip attacker text (R29)', () => {
    let e: unknown;
    try {
      parseJsonc(`{"${'x'.repeat(500)}\\q": 1}`);
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(LockfileError);
    expect((e as Error).message.length).toBeLessThan(200);
    bad('\n::error::x\n');
  });

  it('is linear: a 4 MB document of comments, strings and keys parses quickly', () => {
    const entries: string[] = [];
    for (let i = 0; i < 40_000; i++) entries.push(`"k${i}": ["v${i} // not a comment", /* c */ ${i},], // line\n`);
    const doc = `{${entries.join('')}}`;
    const t0 = performance.now();
    const v = parseJsonc(doc) as Record<string, unknown>;
    expect(Object.keys(v)).toHaveLength(40_000);
    // R110: local max 150 ms (Node) / 81 ms (Bun); ceiling 2000 ms = 13x. A quadratic scan of 4e6 chars is 1.6e13 steps.
    expect(performance.now() - t0).toBeLessThan(2000);
    const t1 = performance.now();
    bad(`"${'\\u0041'.repeat(500_000)}`);
    bad(`/*${'*'.repeat(1_000_000)}`);
    // R110: local max 200 ms (Node) / 119 ms (Bun); ceiling 3000 ms = 15x. A quadratic scan of 1e6 chars is 1e12 steps.
    expect(performance.now() - t1).toBeLessThan(3000);
  }, 60_000);
});

describe('parseJsonc { json: true } (serde_json, Deno deno.lock)', () => {
  const strictBad = (text: string, re: RegExp): void => {
    expect(() => parseJsonc(text, { json: true }), JSON.stringify(text)).toThrow(re);
    expect(() => parseJsonc(text, { json: true })).toThrow(LockfileError);
  };
  it('reads plain JSON as JSONC does', () => {
    expect(parseJsonc('{"a":[1,"x",{"b":null}]}', { json: true })).toEqual({ a: [1, 'x', { b: null }] });
  });
  it('refuses comments, trailing commas and a byte order mark', () => {
    strictBad('{"a":1 // c\n}', /comments are not allowed/);
    strictBad('/* c */ {}', /comments are not allowed/);
    strictBad('{"a":1,}', /trailing comma/);
    strictBad('[1,]', /trailing comma/);
    strictBad('\ufeff{}', /a byte order mark is not allowed/);
    // the JSONC default still takes them
    expect(parseJsonc('\ufeff{"a":[1,],} // c')).toEqual({ a: [1] });
  });
});
