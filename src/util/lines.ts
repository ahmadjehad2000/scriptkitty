/** 1-based line number of the first occurrence of `needle` in `content`, or undefined. */
export function lineOf(content: string, needle: string): number | undefined {
  const idx = content.indexOf(needle);
  if (idx < 0) return undefined;
  let line = 1;
  for (let i = content.indexOf('\n'); i >= 0 && i < idx; i = content.indexOf('\n', i + 1)) line++;
  return line;
}

/** JSON-quote and clip an attacker-controlled string for use in error messages (R29). */
export function quoteClip(s: string, max = 80): string {
  const clipped = s.length > max ? `${s.slice(0, max)}…` : s;
  return JSON.stringify(clipped);
}

const KEY_RE = /^[ \t]*("(?:[^"\\\n]|\\.)*")[ \t]*:[ \t]*\{/gm;

/**
 * One linear pass: 1-based line of the first `"<key>": {` occurrence for every object-valued key.
 * Keys are decoded with JSON.parse; first occurrence wins.
 */
export function objectKeyLines(content: string): Map<string, number> {
  const out = new Map<string, number>();
  let line = 1;
  let pos = 0;
  KEY_RE.lastIndex = 0;
  for (let m = KEY_RE.exec(content); m !== null; m = KEY_RE.exec(content)) {
    for (let i = content.indexOf('\n', pos); i >= 0 && i < m.index; i = content.indexOf('\n', i + 1)) line++;
    pos = m.index;
    let k: unknown;
    try {
      k = JSON.parse(m[1]!);
    } catch {
      continue;
    }
    if (typeof k === 'string' && !out.has(k)) out.set(k, line);
  }
  return out;
}
