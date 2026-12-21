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
