import { SCRIPT_NAMES, type ScriptName } from './model.js';

interface Segment {
  paths: string[];
  opaque: boolean;
}

const OPAQUE: Segment = { paths: [], opaque: true };
const NONE: Segment = { paths: [], opaque: false };

/** Normalize to a posix path inside the package root, or null if absolute/escaping/unsafe. */
function normalizePath(raw: string): string | null {
  if (raw === '' || raw.includes('\\') || raw.includes(':') || raw.startsWith('/')) return null;
  const out: string[] = [];
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  if (out.length === 0 || out.includes('node_modules')) return null;
  return out.join('/');
}

interface Token {
  text: string;
  bad: boolean;
}

/** Whitespace tokenizer with simple quotes. Null on unterminated quote. `bad` = possible shell expansion. */
function tokenize(s: string): Token[] | null {
  const tokens: Token[] = [];
  let cur = '';
  let has = false;
  let bad = false;
  let quote: string | null = null;
  const flush = (): void => {
    if (has) tokens.push({ text: cur, bad });
    cur = '';
    has = false;
    bad = false;
  };
  for (const ch of s) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      else {
        if (quote === '"' && ch === '$') bad = true;
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (ch === ' ' || ch === '\t') flush();
    else {
      if (/[$*?[\]{}~]/.test(ch)) bad = true;
      cur += ch;
      has = true;
    }
  }
  if (quote !== null) return null;
  flush();
  return tokens;
}

const NODE_FLAGS = new Set(['--no-warnings', '--no-deprecation', '--trace-warnings', '--enable-source-maps', '--']);
const DENO_FLAGS = (f: string): boolean =>
  f === '-A' || f === '-q' || f === '--quiet' || f === '--no-check' || f.startsWith('--allow-');

function target(raw: string | undefined, requireExt: boolean): Segment {
  if (raw === undefined) return OPAQUE;
  if (requireExt && !/\.[A-Za-z0-9]+$/.test(raw)) return OPAQUE;
  const p = normalizePath(raw);
  return p === null ? OPAQUE : { paths: [p], opaque: false };
}

/** Skip allowlisted flags; null if any other flag is met. Returns index of first non-flag. */
function skipFlags(args: string[], i: number, allowed: (f: string) => boolean): number | null {
  while (i < args.length && args[i]!.startsWith('-')) {
    if (!allowed(args[i]!)) return null;
    i++;
  }
  return i;
}

function analyzeSegment(text: string): Segment {
  if (/[^\x20-\x7e\t]/.test(text)) return OPAQUE;
  const toks = tokenize(text);
  if (toks === null) return OPAQUE;
  if (toks.length === 0) return NONE;
  if (toks.some((t) => t.bad)) return OPAQUE;
  const [cmd, ...rest] = toks.map((t) => t.text) as [string, ...string[]];
  const args = rest;
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cmd)) return OPAQUE;
  switch (cmd) {
    case 'node':
    case 'tsx':
    case 'ts-node': {
      const i = skipFlags(args, 0, (f) => NODE_FLAGS.has(f));
      return i === null ? OPAQUE : target(args[i], true);
    }
    case 'sh':
    case 'bash': {
      const i = skipFlags(args, 0, () => false);
      return i === null ? OPAQUE : target(args[i], false);
    }
    case 'bun': {
      const i = args[0] === 'run' ? 1 : 0;
      const j = skipFlags(args, i, () => false);
      return j === null ? OPAQUE : target(args[j], true);
    }
    case 'deno': {
      if (args[0] !== 'run') return OPAQUE;
      const i = skipFlags(args, 1, DENO_FLAGS);
      return i === null ? OPAQUE : target(args[i], true);
    }
    case 'node-gyp':
    case 'node-gyp-build':
      return { paths: ['binding.gyp'], opaque: false };
    case 'echo':
    case 'true':
      return NONE;
    case 'exit':
      return args.length === 0 || args[0] === '0' ? NONE : OPAQUE;
  }
  return cmd.includes('/') ? target(cmd, false) : OPAQUE;
}

function analyzeScript(text: string): Segment {
  const paths: string[] = [];
  let opaque = false;
  for (const seg of text.split(/&&|\|\||;|&|\r?\n|\r/)) {
    if (/[|`><]|\$\(/.test(seg)) {
      opaque = true;
      continue;
    }
    const r = analyzeSegment(seg);
    paths.push(...r.paths);
    if (r.opaque) opaque = true;
  }
  return { paths, opaque };
}

export function launchTargets(scripts: Partial<Record<ScriptName, string>>): { paths: string[]; opaque: boolean } {
  const paths = new Set<string>();
  let opaque = false;
  for (const name of SCRIPT_NAMES) {
    const text = scripts[name];
    if (text === undefined) continue;
    const r = analyzeScript(text);
    r.paths.forEach((p) => paths.add(p));
    if (r.opaque) opaque = true;
  }
  return { paths: [...paths].sort(), opaque };
}
