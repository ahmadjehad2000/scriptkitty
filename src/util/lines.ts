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

/**
 * One linear, regex-free pass: 1-based line of the first `"<key>": {` occurrence (key at line start,
 * after spaces/tabs) for every object-valued key. Keys are decoded with JSON.parse; first wins.
 */
export function objectKeyLines(content: string): Map<string, number> {
  const out = new Map<string, number>();
  const n = content.length;
  const blank = (i: number): number => {
    while (i < n && (content[i] === ' ' || content[i] === '\t')) i++;
    return i;
  };
  let line = 1;
  let i = 0;
  while (i < n) {
    let eol = content.indexOf('\n', i);
    if (eol < 0) eol = n;
    let j = blank(i);
    if (content[j] === '"') {
      const start = j;
      j++;
      while (j < eol && content[j] !== '"') j += content[j] === '\\' ? 2 : 1;
      if (j < eol) {
        const lit = content.slice(start, j + 1);
        j = blank(j + 1);
        if (content[j] === ':') {
          j = blank(j + 1);
          if (content[j] === '{') {
            try {
              const k: unknown = JSON.parse(lit);
              if (typeof k === 'string' && !out.has(k)) out.set(k, line);
            } catch {
              /* skip */
            }
          }
        }
      }
    }
    i = eol + 1;
    line++;
  }
  return out;
}
