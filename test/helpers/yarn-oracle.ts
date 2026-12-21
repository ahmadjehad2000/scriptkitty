import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Test oracle: Yarn 1.22.22's own lockfile parser (webpack module 301 of its cli.js bundle), loaded by
// pointing the bundle's entry at that module instead of the CLI main. Never installs or runs anything else.
const require = createRequire(import.meta.url);
const cliPath = require.resolve('yarn/lib/cli.js');
const ENTRY = '__webpack_require__(__webpack_require__.s = 504)';
// yarn's parse() reads the file with safeLoad (YAML) when its native parser throws; flag every such call.
const SAFELOAD = 'safeLoad = _require.safeLoad,';
const FLAG = '__kittyYarnYamlFallback';

type Parse = (text: string, file: string) => { type: string; object: Record<string, unknown> };
let parseFn: Parse | undefined;

function load(): Parse {
  if (parseFn) return parseFn;
  const src = readFileSync(cliPath, 'utf8');
  if (!src.includes(ENTRY) || !src.includes(SAFELOAD)) throw new Error('unexpected yarn bundle layout');
  const Module = require('node:module') as { new (id: string): { filename: string; paths: string[]; exports: unknown; _compile(s: string, f: string): void } };
  const m = new Module(cliPath);
  m.filename = cliPath;
  m.paths = (require('node:module') as unknown as { _nodeModulePaths(p: string): string[] })._nodeModulePaths(cliPath.replace(/[^/\\]*$/, ''));
  const patched = src
    .replace(ENTRY, '__webpack_require__(301)')
    .replace(SAFELOAD, `safeLoad = function () { globalThis.${FLAG} = true; return _require.safeLoad.apply(this, arguments); },`);
  m._compile(patched, cliPath);
  parseFn = (m.exports as { default: Parse }).default;
  return parseFn;
}

export interface YarnRead {
  /** specifier -> entry object, exactly as yarn read it */
  object: Record<string, unknown>;
  /** yarn's native parser rejected the text and its YAML fallback read it (entries are strings) */
  fellBack: boolean;
}

/** Yarn's reading of a lockfile; throws when yarn itself throws. */
export function yarnRead(text: string): YarnRead {
  const parse = load();
  const g = globalThis as Record<string, unknown>;
  g[FLAG] = false;
  const r = parse(text, 'yarn.lock');
  const fellBack = g[FLAG] === true || Object.values(r.object).some((v) => typeof v !== 'object' || v === null);
  return { object: r.object, fellBack };
}
