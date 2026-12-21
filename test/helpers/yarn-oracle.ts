import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Test oracle: Yarn 1.22.22's own code from its cli.js bundle, loaded by making the bundle export its webpack
// `require` instead of running the CLI main: the lockfile parser (module 301), the resolver routing
// `getExoticResolver` (module 75) and its bundled semver (module 27). Never installs or runs anything else.
const require = createRequire(import.meta.url);
const cliPath = require.resolve('yarn/lib/cli.js');
const ENTRY = '__webpack_require__(__webpack_require__.s = 504)';
// yarn's parse() reads the file with safeLoad (YAML) when its native parser throws; flag every such call.
const SAFELOAD = 'safeLoad = _require.safeLoad,';
const FLAG = '__kittyYarnYamlFallback';

type Parse = (text: string, file: string) => { type: string; object: Record<string, unknown> };
type WebpackRequire = (id: number) => unknown;
let req: WebpackRequire | undefined;

function load(): WebpackRequire {
  if (req) return req;
  const src = readFileSync(cliPath, 'utf8');
  if (!src.includes(ENTRY) || !src.includes(SAFELOAD)) throw new Error('unexpected yarn bundle layout');
  const Module = require('node:module') as { new (id: string): { filename: string; paths: string[]; exports: unknown; _compile(s: string, f: string): void } };
  const m = new Module(cliPath);
  m.filename = cliPath;
  m.paths = (require('node:module') as unknown as { _nodeModulePaths(p: string): string[] })._nodeModulePaths(cliPath.replace(/[^/\\]*$/, ''));
  const patched = src
    .replace(ENTRY, '__webpack_require__')
    .replace(SAFELOAD, `safeLoad = function () { globalThis.${FLAG} = true; return _require.safeLoad.apply(this, arguments); },`);
  m._compile(patched, cliPath);
  req = m.exports as WebpackRequire;
  return req;
}

export interface YarnRead {
  /** specifier -> entry object, exactly as yarn read it */
  object: Record<string, unknown>;
  /** yarn's native parser rejected the text and its YAML fallback read it (entries are strings) */
  fellBack: boolean;
}

/** Yarn's reading of a lockfile; throws when yarn itself throws. */
export function yarnRead(text: string): YarnRead {
  const parse = (load()(301) as { default: Parse }).default;
  const g = globalThis as Record<string, unknown>;
  g[FLAG] = false;
  const r = parse(text, 'yarn.lock');
  const fellBack = g[FLAG] === true || Object.values(r.object).some((v) => typeof v !== 'object' || v === null);
  return { object: r.object, fellBack };
}

type Resolver = { name: string; protocol?: string; factory?: unknown } | null;

/**
 * The resolver class name yarn 1.22.22 routes a dependency range to (`getExoticResolver`), or null for the
 * registry (npm) resolver. The `npm:` / `yarn:` alias protocols are anonymous exotic classes that fork the
 * registry resolvers; they come back as `RegistryResolver:<protocol>`. Throws when yarn itself throws on the range (legacy url.parse). Deprecation
 * warnings node's legacy url.parse prints for odd URLs are silenced while it runs.
 */
export function yarnRoute(range: string): string | null {
  const m = load()(75) as { getExoticResolver(p: string): Resolver };
  const p = process as { noDeprecation?: boolean };
  const was = p.noDeprecation;
  p.noDeprecation = true;
  try {
    const R = m.getExoticResolver(range);
    if (R === null) return null;
    return R.factory !== undefined ? `RegistryResolver:${String(R.protocol)}` : R.name;
  } finally {
    p.noDeprecation = was;
  }
}

/** yarn's bundled semver `validRange` (what PackageRequest.normalizeRange consults). */
export function yarnValidRange(range: string): boolean {
  const semver = load()(27) as { validRange(r: string): string | null };
  return semver.validRange(range) !== null;
}

/**
 * Whether yarn's PackageRequest.normalizeRange (cli.js) looks for `<cwd>/<range>/package.json` and, if it
 * exists, installs that directory instead: no ':' or '@', no exotic resolver, not a valid semver range.
 */
export function yarnConsultsDisk(range: string): boolean {
  return !range.includes(':') && !range.includes('@') && yarnRoute(range) === null && !yarnValidRange(range);
}

/**
 * R107: the fetcher type Yarn 1.22.22 gives a lockfile entry whose `resolved` is `resolved` and that an npm-resolver
 * range (a registry range) locked: PackageRequest#getLocked('tarball') (module 117), called on a stand-in request
 * whose lockfile holds just that entry. 'git' (GitFetcher) or 'tarball' (TarballFetcher, which checks `integrity`).
 */
export function yarnLockedRemoteType(resolved: string): string {
  const PackageRequest = (load()(117) as { default: { prototype: { getLocked(this: unknown, t: string): { _remote: { type: string } } | null } } }).default;
  const shrunk = { name: '@kitty-fixture/purr', version: '0.4.1', resolved, integrity: 'sha512-AAAA', uid: '0.4.1' };
  const stand = { pattern: '@kitty-fixture/purr@0.4.1', lockfile: { getLocked: () => shrunk } };
  const locked = PackageRequest.prototype.getLocked.call(stand, 'tarball');
  if (locked === null) throw new Error('yarn found no locked entry');
  return locked._remote.type;
}
