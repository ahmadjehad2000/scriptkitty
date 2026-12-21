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
 * after spaces/tabs) for every object-valued key (array-valued with `opener` '['). Keys are decoded with
 * JSON.parse; first wins.
 */
export function objectKeyLines(content: string, opener: '{' | '[' = '{'): Map<string, number> {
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
          if (content[j] === opener) {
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

/**
 * One linear, regex-free pass over a block-style YAML file: 1-based line of every direct key of the
 * top-level mapping `section` (keys at the section's first key indent). Single-line plain, 'single' and
 * "double" quoted keys only; first occurrence wins. Cosmetic: a miss just means no line number.
 */
export function yamlSectionKeyLines(content: string, section: string): Map<string, number> {
  const out = new Map<string, number>();
  const n = content.length;
  const head = `${section}:`;
  let inSection = false;
  let keyIndent = -1;
  let line = 0;
  let i = 0;
  while (i < n) {
    let eol = content.indexOf('\n', i);
    if (eol < 0) eol = n;
    line++;
    const c = content[i];
    if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r' && c !== '#' && i < eol) {
      // a top-level line: starts, continues or ends the section
      inSection = content.startsWith(head, i) && (i + head.length >= eol || ' \t\r'.includes(content[i + head.length]!));
      keyIndent = -1;
    } else if (inSection) {
      let j = i;
      while (j < eol && content[j] === ' ') j++;
      const ch = content[j];
      if (j < eol && ch !== '#' && ch !== '\r' && ch !== '\t' && (keyIndent < 0 || j - i === keyIndent)) {
        if (keyIndent < 0) keyIndent = j - i;
        const key = readYamlKey(content, j, eol);
        if (key !== undefined && !out.has(key)) out.set(key, line);
      }
    }
    i = eol + 1;
  }
  return out;
}

function readYamlKey(s: string, start: number, eol: number): string | undefined {
  const q = s[start];
  let end = eol;
  while (end > start && (s[end - 1] === '\r' || s[end - 1] === ' ' || s[end - 1] === '\t')) end--;
  if (q === "'" || q === '"') {
    let j = start + 1;
    while (j < end) {
      if (q === "'") {
        if (s[j] === "'") {
          if (s[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      } else {
        if (s[j] === '"') break;
        j += s[j] === '\\' ? 2 : 1;
      }
    }
    if (j >= end) return undefined;
    let k = j + 1;
    while (k < end && (s[k] === ' ' || s[k] === '\t')) k++;
    if (s[k] !== ':' || (k + 1 < end && s[k + 1] !== ' ' && s[k + 1] !== '\t')) return undefined;
    const lit = s.slice(start + 1, j);
    if (q === "'") return lit.replaceAll("''", "'");
    try {
      const v: unknown = JSON.parse(`"${lit}"`);
      return typeof v === 'string' ? v : undefined;
    } catch {
      return undefined;
    }
  }
  if (q === '-' || q === '?' || q === '[' || q === '{' || q === '&' || q === '*' || q === '!' || q === '|' || q === '>') {
    return undefined;
  }
  // bounded to this line: an unbounded indexOf on colon-less lines is quadratic over many lines
  for (let j = start; j < end; j++) {
    if (s[j] === ':' && (j + 1 >= end || s[j + 1] === ' ' || s[j + 1] === '\t')) return s.slice(start, j);
  }
  return undefined;
}

/**
 * One linear, regex-free pass: 1-based line of every top-level key of a block-style YAML mapping (a key at
 * column 0, plain or quoted, single-line). First occurrence wins; cosmetic like yamlSectionKeyLines.
 */
export function yamlTopKeyLines(content: string): Map<string, number> {
  const out = new Map<string, number>();
  const n = content.length;
  let line = 0;
  let i = content.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < n) {
    let eol = content.indexOf('\n', i);
    if (eol < 0) eol = n;
    line++;
    const c = content[i];
    if (i < eol && c !== ' ' && c !== '\t' && c !== '#' && c !== '\r') {
      const key = readYamlKey(content, i, eol);
      if (key !== undefined && !out.has(key)) out.set(key, line);
    }
    i = eol + 1;
  }
  return out;
}
