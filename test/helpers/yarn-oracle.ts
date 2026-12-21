import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Test oracle: Yarn 1.22.22's own lockfile parser (webpack module 301 of its cli.js bundle), loaded by
// pointing the bundle's entry at that module instead of the CLI main. Never installs or runs anything else.
const require = createRequire(import.meta.url);
const cliPath = require.resolve('yarn/lib/cli.js');
const ENTRY = '__webpack_require__(__webpack_require__.s = 504)';

type Parse = (text: string, file: string) => { type: string; object: Record<string, unknown> };
let parseFn: Parse | undefined;

function load(): Parse {
  if (parseFn) return parseFn;
  const src = readFileSync(cliPath, 'utf8');
  if (!src.includes(ENTRY)) throw new Error('unexpected yarn bundle layout');
  const Module = require('node:module') as { new (id: string): { filename: string; paths: string[]; exports: unknown; _compile(s: string, f: string): void } };
  const m = new Module(cliPath);
  m.filename = cliPath;
  m.paths = (require('node:module') as unknown as { _nodeModulePaths(p: string): string[] })._nodeModulePaths(cliPath.replace(/[^/\\]*$/, ''));
  m._compile(src.replace(ENTRY, '__webpack_require__(301)'), cliPath);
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
  const r = load()(text, 'yarn.lock');
  const fellBack = Object.values(r.object).some((v) => typeof v !== 'object' || v === null);
  return { object: r.object, fellBack };
}
