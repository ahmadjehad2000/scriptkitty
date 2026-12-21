import { SCRIPT_NAMES, type ScriptName } from './model.js';

interface Segment {
  paths: string[];
  opaque: boolean;
}

const OPAQUE: Segment = { paths: [], opaque: true };
const NONE: Segment = { paths: [], opaque: false };

/** Normalize to a posix path inside the package root, or null if absolute/escaping. */
function normalizePath(raw: string): string | null {
  if (raw === '' || raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  const out: string[] = [];
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return out.length === 0 ? null : out.join('/');
}

function tokenize(s: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let has = false;
  let quote: string | null = null;
  for (const ch of s) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur !== '') tokens.push(cur);
      cur = '';
      has = false;
    } else cur += ch;
  }
  if (has || cur !== '') tokens.push(cur);
  return tokens;
}

const RUNTIMES = new Set(['node', 'bun', 'deno', 'sh', 'bash', 'tsx', 'ts-node']);

function fileSegment(raw: string | undefined): Segment {
  if (raw === undefined) return OPAQUE;
  const p = normalizePath(raw);
  return p === null ? OPAQUE : { paths: [p], opaque: false };
}

function analyzeSegment(text: string): Segment {
  const tokens = tokenize(text);
  if (tokens.length === 0) return NONE;
  const [cmd, ...args] = tokens as [string, ...string[]];
  if (RUNTIMES.has(cmd)) {
    let i = 0;
    if (cmd === 'deno' || cmd === 'bun') {
      if (args[0] === 'run' || args[0] === 'x') i = 1;
    }
    while (i < args.length && args[i]!.startsWith('-')) {
      if (/^(-[epc]|--(eval|print)(=.*)?)$/.test(args[i]!)) return OPAQUE;
      i++;
    }
    return fileSegment(args[i]);
  }
  if (cmd === 'node-gyp' || cmd === 'node-gyp-build') return { paths: ['binding.gyp'], opaque: false };
  if (cmd === 'echo' || cmd === 'true') return NONE;
  if (cmd === 'exit' && (args.length === 0 || args[0] === '0')) return NONE;
  if (cmd.startsWith('./') || cmd.startsWith('/') || cmd.includes('/')) return fileSegment(cmd);
  return OPAQUE;
}

function analyzeScript(text: string): Segment {
  const paths: string[] = [];
  let opaque = false;
  for (const seg of text.split(/&&|\|\||;/)) {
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
