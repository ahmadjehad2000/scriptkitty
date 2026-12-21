const ZWJ = '\u200d';

const UNSAFE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\uFEFF]/u;
const SPACE_RE = /\p{Zs}/u;

function isUnsafe(ch: string): boolean {
  return UNSAFE_RE.test(ch) || (ch !== ' ' && SPACE_RE.test(ch));
}

function escapeCp(cp: number): string {
  const hex = cp.toString(16).padStart(4, '0');
  return cp > 0xffff ? `\\u{${hex.toUpperCase()}}` : `\\u${hex}`;
}

/**
 * Make attacker-controlled text safe to print: control, line-separator, BOM and
 * bidi characters become `\uXXXX` escapes; output is at most `max` characters.
 */
export function sanitizeText(s: string, max = 300): string {
  const pieces: string[] = [];
  let len = 0;
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0) as number;
    const piece = isUnsafe(ch) ? escapeCp(cp) : ch;
    pieces.push(piece);
    len += piece.length;
  }
  if (len <= max) return pieces.join('');
  let out = '';
  for (const piece of pieces) {
    if (out.length + piece.length > max - 1) break;
    out += piece;
  }
  return `${out}…`;
}

const URL_RE = /(?:https?:\/\/|www\.)[^\s]*/gi;

/** Inline code span whose fence is longer than any backtick run in the content. */
export function codeSpan(s: string, max = 300): string {
  const text = sanitizeText(s, max).replace(/<!--/g, `<${ZWJ}!--`).replace(/-->/g, `--${ZWJ}>`);
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  const fence = '`'.repeat(longest + 1);
  const pad = /^[` ]|[` ]$/.test(text) || text === '' ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function escapeChunk(s: string): string {
  return s
    .replace(/<!--/g, '<\\!--')
    .replace(/-->/g, '--\\>')
    .replace(/[\\`*_[\]<>|~&!]/g, (c) => `\\${c}`)
    .replace(/@/g, `@${ZWJ}`)
    .replace(/#/g, `#${ZWJ}`);
}

/** Sanitize, then neutralize markdown syntax, mentions, issue refs, HTML comments and autolinks. */
export function escapeMd(s: string, max = 300): string {
  const text = sanitizeText(s, max);
  let out = '';
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const idx = m.index as number;
    out += escapeChunk(text.slice(last, idx)) + codeSpan(m[0]);
    last = idx + m[0].length;
  }
  return out + escapeChunk(text.slice(last));
}
