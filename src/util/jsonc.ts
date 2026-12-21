/**
 * R61: a strict, linear-time reader for the JSONC that Bun writes to bun.lock (JSON plus `//` and `/* *\/`
 * comments and trailing commas), throwing LockfileError on every input Bun's own reader refuses or might read
 * differently. Observed against Bun 1.4.4 (`bun install --frozen-lockfile`, `bun pm ls`; task-17 report):
 *
 * - Bun's reader is a JavaScript lexer in JSON mode. It also accepts single-quoted strings, JS escapes (`\x41`),
 *   hex numbers (`0x2`), JS whitespace (\v, \f, U+00A0, U+2028, U+2029, a BOM anywhere) and ignores anything after
 *   the root value. None of that is accepted here: such a file is not one Bun writes, and refusing it costs nothing.
 * - A `//` comment ends at LF, CR, U+2028 or U+2029 for Bun (not at U+0085). A line comment containing U+2028 or
 *   U+2029 is refused, so the two readers can never disagree on where a comment ends. `/*` ends at the first `*\/`.
 * - Bun warns about a duplicate key and keeps going (a duplicate package path is an error, anything else is read
 *   one way or the other); JSON.parse keeps the last. Every duplicate key, at any depth, is refused here.
 * - Bun refuses lone surrogate escapes and raw control characters in strings, as here.
 * - U+FFFD is refused anywhere: it is what the UTF-8 decoder makes of bytes Bun may read as something else.
 *
 * Objects have a null prototype, so `__proto__` is an ordinary key. Nesting is limited to 64 levels.
 */
import { LockfileError } from '../lockfiles/types.js';
import { quoteClip } from './lines.js';

const MAX_DEPTH = 64;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const HEX4 = /^[0-9a-fA-F]{4}$/;
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

export interface JsoncOptions {
  /**
   * Plain JSON, as serde_json reads it (Deno's deno.lock): comments, trailing commas and a leading byte order
   * mark are refused too.
   */
  json?: boolean;
}

export function parseJsonc(text: string, opts: JsoncOptions = {}): unknown {
  const n = text.length;
  const json = opts.json === true;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const fail = (what: string, at = i): LockfileError => {
    let line = 1;
    let col = 1;
    for (let k = 0; k < at && k < n; k++) {
      const c = text.charCodeAt(k);
      if (c === 0x0a || (c === 0x0d && text.charCodeAt(k + 1) !== 0x0a)) {
        line++;
        col = 1;
      } else if (c !== 0x0d) col++;
    }
    return new LockfileError(`${what} at line ${line} column ${col}`);
  };

  const bad = text.indexOf('\ufffd');
  if (bad >= 0) throw fail('U+FFFD (invalid UTF-8) is not allowed', bad);
  if (json && i === 1) throw fail('a byte order mark is not allowed', 0);

  /** Whitespace (JSON's four) and comments. */
  const skip = (): void => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        i++;
      } else if (json && c === 0x2f && (text.charCodeAt(i + 1) === 0x2f || text.charCodeAt(i + 1) === 0x2a)) {
        throw fail('comments are not allowed');
      } else if (c === 0x2f && text.charCodeAt(i + 1) === 0x2f) {
        const start = i;
        i += 2;
        while (i < n) {
          const d = text.charCodeAt(i);
          if (d === 0x0a || d === 0x0d) break;
          if (d === 0x2028 || d === 0x2029) throw fail('line comment containing U+2028 or U+2029', start);
          i++;
        }
      } else if (c === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
        const end = text.indexOf('*/', i + 2);
        if (end < 0) throw fail('unterminated block comment');
        i = end + 2;
      } else return;
    }
  };

  const parseString = (): string => {
    // text[i] === '"'
    let out = '';
    let from = ++i;
    for (;;) {
      if (i >= n) throw fail('unterminated string');
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        out += text.slice(from, i);
        i++;
        return out;
      }
      if (c < 0x20) throw fail('raw control character in string');
      if (c >= 0xd800 && c <= 0xdfff) {
        const next = text.charCodeAt(i + 1);
        if (c > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) throw fail('lone surrogate in string');
        i += 2;
        continue;
      }
      if (c !== 0x5c) {
        i++;
        continue;
      }
      out += text.slice(from, i);
      const e = text[i + 1];
      if (e !== undefined && e !== 'u' && Object.prototype.hasOwnProperty.call(SIMPLE_ESCAPES, e)) {
        out += SIMPLE_ESCAPES[e]!;
        i += 2;
      } else if (e === 'u') {
        const code = hex4(i + 2);
        i += 6;
        if (code >= 0xdc00 && code <= 0xdfff) throw fail('lone surrogate escape in string', i - 6);
        if (code >= 0xd800 && code <= 0xdbff) {
          if (text[i] !== '\\' || text[i + 1] !== 'u') throw fail('lone surrogate escape in string', i - 6);
          const low = hex4(i + 2);
          if (low < 0xdc00 || low > 0xdfff) throw fail('lone surrogate escape in string', i - 6);
          out += String.fromCharCode(code, low);
          i += 6;
        } else out += String.fromCharCode(code);
      } else throw fail('invalid escape in string');
      from = i;
    }
  };

  const hex4 = (at: number): number => {
    const h = text.slice(at, at + 4);
    if (!HEX4.test(h)) throw fail('invalid \\u escape in string', at - 2);
    return parseInt(h, 16);
  };

  const parseValue = (depth: number): unknown => {
    skip();
    if (i >= n) throw fail('unexpected end of input');
    const c = text[i]!;
    if (c === '{' || c === '[') {
      if (depth >= MAX_DEPTH) throw fail('nested too deep');
      return c === '{' ? parseObject(depth + 1) : parseArray(depth + 1);
    }
    if (c === '"') return parseString();
    if (c === '-' || (c >= '0' && c <= '9')) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(text);
      if (m === null) throw fail('invalid number');
      i += m[0].length;
      return Number(m[0]);
    }
    for (const [word, value] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ] as const) {
      if (text.startsWith(word, i)) {
        i += word.length;
        return value;
      }
    }
    throw fail('unexpected character');
  };

  const parseObject = (depth: number): Record<string, unknown> => {
    i++; // '{'
    const obj = Object.create(null) as Record<string, unknown>;
    let comma = false;
    for (;;) {
      skip();
      if (text[i] === '}') {
        if (json && comma) throw fail('trailing comma');
        i++;
        return obj;
      }
      if (text[i] !== '"') throw fail(i >= n ? 'unterminated object' : 'expected a string key or "}"');
      const keyAt = i;
      const key = parseString();
      skip();
      if (text[i] !== ':') throw fail('expected ":"');
      i++;
      const value = parseValue(depth);
      if (Object.prototype.hasOwnProperty.call(obj, key)) throw fail(`duplicate key ${quoteClip(key)}`, keyAt);
      obj[key] = value;
      skip();
      comma = text[i] === ',';
      if (comma) i++;
      else if (text[i] === '}') {
        i++;
        return obj;
      } else throw fail(i >= n ? 'unterminated object' : 'expected "," or "}"');
    }
  };

  const parseArray = (depth: number): unknown[] => {
    i++; // '['
    const arr: unknown[] = [];
    let comma = false;
    for (;;) {
      skip();
      if (text[i] === ']') {
        if (json && comma) throw fail('trailing comma');
        i++;
        return arr;
      }
      if (text[i] === ',') throw fail('unexpected ","');
      arr.push(parseValue(depth));
      skip();
      comma = text[i] === ',';
      if (comma) i++;
      else if (text[i] === ']') {
        i++;
        return arr;
      } else throw fail(i >= n ? 'unterminated array' : 'expected "," or "]"');
    }
  };

  const value = parseValue(0);
  skip();
  if (i < n) throw fail('unexpected content after the root value');
  return value;
}
