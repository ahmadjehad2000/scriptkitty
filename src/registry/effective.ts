/**
 * R57: the registry a package manager fetches a registry entry from when its lockfile records no URL (Yarn
 * Berry `npm:<version>`, pnpm `resolution: {integrity}`, and the default-registry entries of Bun and Deno),
 * computed from the tree's own config files as that package manager reads them, plus the machine's env and user
 * config (shared with scriptkitty, never from the tree). Read-only: nothing here sends a request or credentials.
 *
 * Anything the package manager might read differently (env interpolation, Yarn's `onConflict` maps, ini syntax
 * this reader does not model, config files it does not read) is "unknown" (`undefined`): the caller treats an
 * unknown registry as a different one.
 *
 * - Yarn Berry (Configuration + npmConfigUtils, 4.19.0): for a scope with an `npmScopes` entry, that entry's
 *   `npmRegistryServer`, which defaults to https://registry.yarnpkg.com (never the top-level server); the `jsr`
 *   scope without an entry is https://npm.jsr.io/; anything else `npmRegistryServer` (env
 *   `YARN_NPM_REGISTRY_SERVER`, any case, beats the project `.yarnrc.yml`), then https://registry.yarnpkg.com.
 *   `.npmrc` and `NPM_CONFIG_REGISTRY` are never read. A trailing `/` is dropped.
 *   Not modelled, so unknown: `YARN_RC_FILENAME` (another rc file), `YARN_NPM_SCOPES` (for scoped names).
 *   Not read (lower precedence, so at worst a false finding): .yarnrc.yml files above the project, ~/.yarnrc.yml.
 * - Deno: R75, denoRegistry below.
 * - npm, pnpm (npm config): `@scope:registry`, then `registry`, each from env (`npm_config_registry`),
 *   the project `.npmrc`, then the user `.npmrc`; default https://registry.npmjs.org. Keys are read as the `ini`
 *   package reads them (quotes, comments, a `[]` suffix); any but the canonical spelling of a registry key makes
 *   the file unknown (NC1). The engine consults this only for SRI-less entries without a URL (R59: Bun, Deno).
 * - Bun 1.4.4 (R63, observed with real installs, task-17 report): a scope's registry from bunfig.toml
 *   `[install.scopes]`, then the project `.npmrc`, then the user `.npmrc` beats any default registry; the default
 *   registry is env `BUN_CONFIG_REGISTRY`, then `NPM_CONFIG_REGISTRY`, then `npm_config_registry`, then bunfig.toml
 *   `[install] registry`, then the project `.npmrc`, then the user `.npmrc`, then https://registry.npmjs.org.
 *   bunfig.toml is read in a small TOML subset (bunfigLayer); anything else in it makes every registry unknown.
 *   Not read (machine config, not the tree under review): ~/.bunfig.toml and $XDG_CONFIG_HOME/.bunfig.toml.
 * - Yarn classic: its `.yarnrc` is not read: its presence makes every registry unknown; else as npm, with the
 *   default https://registry.yarnpkg.com.
 */
import { UsageError, type PmId } from '../core/model.js';
import type { DirEntry, ReadFile } from '../util/fsread.js';
import { isObj, parseStrictYaml, StrictYamlError } from '../util/yamlstrict.js';

/** Machine config the package manager and scriptkitty share (never from the tree under review). */
export interface MachineRegistryConfig {
  env: Record<string, string | undefined>;
  /** The user's npm config text (~/.npmrc), as scriptkitty reads it. */
  userNpmrc?: string;
  /**
   * R77: the user npm config scriptkitty read is not `$HOME/.npmrc` (NPM_CONFIG_USERCONFIG names another file).
   * npm, pnpm and Bun read that file; Deno reads only `$HOME/.npmrc`, so its registry is unknown.
   */
  userConfigNotHome?: boolean;
}

/** Registry base URL (with a trailing slash) for a package name, or undefined when it cannot be told. */
export type RegistryOf = (name: string) => string | undefined;

export const NPM_DEFAULT = 'https://registry.npmjs.org/';
export const YARN_DEFAULT = 'https://registry.yarnpkg.com/';
/** Yarn 4's built-in `jsr` scope configuration (plugin-npm). */
export const JSR_DEFAULT = 'https://npm.jsr.io/';

/** A registry URL as origin + path with a trailing slash; undefined for anything but plain http(s). */
export function normalizeRegistryUrl(raw: string): string | undefined {
  const t = raw.trim();
  if (t === '' || t.includes('\\')) return undefined;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') return undefined;
  const path = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
  return `${u.origin}${path}`;
}

const scopeOf = (name: string): string | undefined => {
  if (!name.startsWith('@')) return undefined;
  const slash = name.indexOf('/');
  return slash < 0 ? undefined : name.slice(1, slash);
};

const envGet = (env: Record<string, string | undefined>, lower: string): string | undefined => {
  let hit: string | undefined;
  for (const [k, v] of Object.entries(env)) if (k.toLowerCase() === lower && v !== undefined) hit = v;
  return hit;
};
const envHas = (env: Record<string, string | undefined>, lower: string): boolean => envGet(env, lower) !== undefined;

const UNKNOWN: RegistryOf = () => undefined;

type Value = { url: string } | 'unknown';
/** Only a value already in canonical form (origin + path, optional trailing '/') is one every reader agrees on. */
const valueOf = (raw: string): Value => {
  const url = raw.includes('$') ? undefined : normalizeRegistryUrl(raw);
  return url === undefined || (url !== raw && url !== `${raw}/`) ? 'unknown' : { url };
};
const pick = (v: Value): string | undefined => (v === 'unknown' ? undefined : v.url);

/** Yarn Berry's view of `.yarnrc.yml` (subset only: what js-yaml and `yaml` read alike), or undefined. */
async function berryRegistry(read: ReadFile, env: Record<string, string | undefined>): Promise<RegistryOf> {
  if (envHas(env, 'yarn_rc_filename')) return UNKNOWN;
  const text = await read('.yarnrc.yml');
  let doc: unknown = {};
  if (text !== undefined) {
    try {
      doc = parseStrictYaml(text, { failsafe: true, yarnSubset: true, sequences: true, singleQuotes: true });
    } catch {
      return UNKNOWN;
    }
    if (doc === null || doc === undefined || doc === '') doc = {};
    if (!isObj(doc)) return UNKNOWN;
  }
  const rc = doc as Record<string, unknown>;
  // the top-level server: env beats the project rc
  let top: Value = { url: YARN_DEFAULT };
  const rcTop = rc['npmRegistryServer'];
  if (rcTop !== undefined) top = typeof rcTop === 'string' ? valueOf(rcTop) : 'unknown';
  const envTop = envGet(env, 'yarn_npm_registry_server');
  if (envTop !== undefined) top = valueOf(envTop);
  // scopes: `onConflict`/`value` wrappers and non-map shapes are unknown
  const scopes = rc['npmScopes'];
  let scopeOfName: (scope: string) => Value | undefined;
  if (scopes === undefined) scopeOfName = () => undefined;
  else if (!isObj(scopes) || 'onConflict' in scopes || 'value' in scopes) scopeOfName = () => 'unknown';
  else {
    scopeOfName = (scope) => {
      if (!Object.prototype.hasOwnProperty.call(scopes, scope)) return undefined;
      const s = scopes[scope];
      if (!isObj(s) || 'onConflict' in s || 'value' in s) return 'unknown';
      const v = s['npmRegistryServer'];
      // NC2: a scope entry is a SHAPE whose npmRegistryServer defaults to registry.yarnpkg.com (getScopeRegistry
      // reads it, never the top-level server)
      if (v === undefined) return { url: YARN_DEFAULT };
      return typeof v === 'string' ? valueOf(v) : 'unknown';
    };
  }
  // NC2: getScopeConfiguration falls back to a built-in `jsr` scope when npmScopes has none
  const withJsr = scopeOfName;
  scopeOfName = (scope) => withJsr(scope) ?? (scope === 'jsr' ? { url: JSR_DEFAULT } : undefined);
  const envScopes = envHas(env, 'yarn_npm_scopes');
  return (name) => {
    const scope = scopeOf(name);
    if (scope !== undefined) {
      if (envScopes) return undefined;
      const s = scopeOfName(scope);
      if (s !== undefined) return pick(s);
    }
    return pick(top);
  };
}

interface NpmrcLayer {
  registry?: Value;
  scopes: Map<string, Value>;
}

const CANONICAL_SCOPE_KEY = /^@[a-z0-9][a-z0-9._~-]*:registry$/;

/** A key as the `ini` package's `unsafe()` reads it (npm and pnpm), then without an array `[]` suffix. */
function iniKey(raw: string): string {
  let v = raw.trim();
  if (v.length > 1 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    if (v.startsWith("'")) v = v.slice(1, -1);
    try {
      v = String(JSON.parse(v));
    } catch {
      // ini keeps the text as it is
    }
  } else {
    let out = '';
    let esc = false;
    for (const ch of v) {
      if (esc) {
        out += '\\;#'.includes(ch) ? ch : `\\${ch}`;
        esc = false;
      } else if (ch === ';' || ch === '#') break;
      else if (ch === '\\') esc = true;
      else out += ch;
    }
    v = (esc ? `${out}\\` : out).trim();
  }
  return v.length > 2 && v.endsWith('[]') ? v.slice(0, -2) : v;
}

/**
 * The registry keys of one .npmrc (ini) layer. Lines npm's ini parser could read otherwise (a section, a value
 * with `;`, `#` or a backslash, a key spelled `Registry`) make the whole layer unknown (undefined).
 */
/**
 * R78/R78a: npm, pnpm and Bun expand ${VAR} in .npmrc keys, so such a key can become any key (a registry, a
 * cache or modules dir). A per-host credential key (`//…` ending in a literal credential suffix, such as GitLab's
 * documented `//${CI_SERVER_HOST}/…/:_authToken`) stays a credential key whatever it expands to: exempt.
 */
const CREDENTIAL_KEY = /^\/\/.*:(?:_authToken|_auth|username|_password|email|certfile|keyfile)$/;
const envExpandedKey = (key: string): boolean => key.includes('${') && !CREDENTIAL_KEY.test(key);

/** The .npmrc keys as written (ini-decoded, case kept), for the R78 ${VAR} rule. */
function npmrcRawKeys(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n|\r/)) {
    const t = line.trim();
    if (t === '' || t.startsWith('#') || t.startsWith(';') || t.startsWith('[')) continue;
    const eq = t.indexOf('=');
    out.push(iniKey(eq < 0 ? t : t.slice(0, eq)));
  }
  return out;
}

function npmrcLayer(text: string, env: Record<string, string | undefined>): NpmrcLayer | undefined {
  const out: NpmrcLayer = { scopes: new Map() };
  for (const line of text.split(/\r?\n|\r/)) {
    const t = line.trim();
    if (t === '' || t.startsWith('#') || t.startsWith(';')) continue;
    if (t.startsWith('[')) return undefined;
    const eq = t.indexOf('=');
    if (eq < 0 && /registry$/i.test(iniKey(t))) return undefined; // ini reads a bare key as `true`
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim();
    // R78 (I1), R78a: npm, pnpm and Bun expand ${VAR} in keys too, so such a key can be a registry key
    if (envExpandedKey(iniKey(key))) return undefined;
    // NC1: the key npm/pnpm see (ini strips quotes, comments and a trailing []); any form of a registry key but
    // the canonical `registry` / `@scope:registry` makes the layer unknown
    if (!/registry$/i.test(iniKey(key))) continue;
    const isReg = key === 'registry';
    if (!isReg && !CANONICAL_SCOPE_KEY.test(key)) return undefined;
    let v = t.slice(eq + 1).trim();
    if (/[;#\\]/.test(v)) return undefined;
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    // npm expands ${NAME} from the environment; a missing name fails npm's config load
    let ok = true;
    v = v.replace(/\$\{([^}]*)\}/g, (_m, n: string) => {
      const e = /^[A-Za-z0-9_]+$/.test(n) ? env[n] : undefined;
      if (e === undefined) ok = false;
      return e ?? '';
    });
    const val: Value = ok ? valueOf(v) : 'unknown';
    if (isReg) out.registry = val;
    else out.scopes.set(key.slice(1, -':registry'.length), val);
  }
  return out;
}

async function npmStyleRegistry(read: ReadFile, machine: MachineRegistryConfig, fallback: string): Promise<RegistryOf> {
  const project = await read('.npmrc');
  const layers: NpmrcLayer[] = [];
  const envReg = envGet(machine.env, 'npm_config_registry');
  const envLayer: NpmrcLayer = { scopes: new Map() };
  if (envReg !== undefined) envLayer.registry = valueOf(envReg);
  layers.push(envLayer);
  for (const text of [project, machine.userNpmrc]) {
    if (text === undefined) continue;
    const l = npmrcLayer(text, machine.env);
    if (l === undefined) return UNKNOWN;
    layers.push(l);
  }
  return (name) => {
    const scope = scopeOf(name);
    if (scope !== undefined) {
      for (const l of layers) {
        const s = l.scopes.get(scope);
        if (s !== undefined) return pick(s);
      }
    }
    for (const l of layers) if (l.registry !== undefined) return pick(l.registry);
    return fallback;
  };
}

/** Deno's built-in registry for the `jsr` scope (env JSR_NPM_URL). */
export const DENO_JSR_DEFAULT = 'https://npm.jsr.io/';
const DENO_SCOPE_KEY = /^@([a-z0-9][a-z0-9._~-]*):registry$/;
/** A per-host key (`//host/path/:_authToken`...) Deno's ini reader takes as it is written: never a registry. */
const DENO_HOST_KEY = /^\/\/[^\s"'#;\\=]*$/;

/**
 * R75: one .npmrc as Deno 2.9.9 reads its registry keys (libs/npmrc: its own ini reader, then `registry` and
 * `@<scope>:registry` compared exactly). Only text both readers split alike is read: printable ASCII lines; a line
 * that mentions `registry` (any case) must be exactly `registry=<url>` or `@<scope>:registry=<url>` with a plain
 * value (or one in quotes), unless its key is a `//host…` setting. Anything else (a section, a quoted key, a
 * comment or escape on such a line, `${VAR}`, `replace-registry-host`, a lone CR or any other character) makes the
 * layer unknown.
 */
function denoNpmrcLayer(text: string): NpmrcLayer | undefined {
  if (/[^\t\n\r\x20-\x7e]|\r(?!\n)/.test(text)) return undefined;
  const out: NpmrcLayer = { scopes: new Map() };
  for (const raw of text.split('\n')) {
    const t = (raw.endsWith('\r') ? raw.slice(0, -1) : raw).trim();
    if (t === '' || t.startsWith('#') || t.startsWith(';')) continue;
    if (t.startsWith('[')) return undefined;
    const eq = t.indexOf('=');
    const key = (eq < 0 ? t : t.slice(0, eq)).trim();
    if (DENO_HOST_KEY.test(key)) continue;
    if (!/registry/i.test(t)) continue;
    if (eq < 0) return undefined;
    let value = t.slice(eq + 1).trim();
    // a value in quotes is Deno's (and ini's) string without them
    const q = /^"([^"\\]*)"$|^'([^'\\]*)'$/.exec(value);
    if (q !== null) value = (q[1] ?? q[2]!).trim();
    if (!/^[^\s"'#;\\$]+$/.test(value)) return undefined;
    const v = valueOf(value);
    if (key === 'registry') out.registry = v;
    else {
      const m = DENO_SCOPE_KEY.exec(key);
      if (m === null) return undefined;
      out.scopes.set(m[1]!, v);
    }
  }
  return out;
}

/**
 * R75 (Deno 2.9.9, libs/resolver/npmrc.rs + libs/npmrc; precedence observed with real installs): a scope's registry
 * from the project .npmrc (beside the root package.json or deno.json), then $HOME/.npmrc (never NPM_CONFIG_USERCONFIG:
 * R77, unknown when that names another file); the `jsr` scope
 * otherwise env JSR_NPM_URL, then https://npm.jsr.io/; the default registry env NPM_CONFIG_REGISTRY (that exact
 * name: npm_config_registry is not read) before the project .npmrc `registry`, then the user's, then
 * https://registry.npmjs.org/. `replace-registry-host` (env or either file) moves even rebuilt tarball URLs (`never`
 * sends an entry without one to registry.npmjs.org): unknown.
 */
async function denoRegistry(read: ReadFile, machine: MachineRegistryConfig): Promise<RegistryOf> {
  const env = machine.env;
  if (env['NPM_CONFIG_REPLACE_REGISTRY_HOST'] !== undefined || env['npm_config_replace_registry_host'] !== undefined) return UNKNOWN;
  // R77: the user layer below is a file Deno does not read; $HOME/.npmrc (which it reads) is not known here
  if (machine.userConfigNotHome === true) return UNKNOWN;
  const layers: NpmrcLayer[] = [];
  for (const text of [await read('.npmrc'), machine.userNpmrc]) {
    if (text === undefined) continue;
    const l = denoNpmrcLayer(text);
    if (l === undefined) return UNKNOWN;
    layers.push(l);
  }
  const envRaw = env['NPM_CONFIG_REGISTRY'];
  const envReg: Value | undefined = envRaw === undefined ? undefined : valueOf(envRaw);
  const jsrRaw = env['JSR_NPM_URL'];
  const jsr: Value = jsrRaw === undefined ? { url: DENO_JSR_DEFAULT } : valueOf(jsrRaw);
  return (name) => {
    const scope = scopeOf(name);
    if (scope !== undefined) {
      for (const l of layers) {
        const s = l.scopes.get(scope);
        if (s !== undefined) return pick(s);
      }
      if (scope === 'jsr') return pick(jsr);
    }
    if (envReg !== undefined) return pick(envReg);
    for (const l of layers) if (l.registry !== undefined) return pick(l.registry);
    return NPM_DEFAULT;
  };
}

const BUN_ENV = ['BUN_CONFIG_REGISTRY', 'NPM_CONFIG_REGISTRY', 'npm_config_registry'] as const;

async function bunRegistry(read: ReadFile, machine: MachineRegistryConfig): Promise<RegistryOf> {
  // R68 (C2): a registry key in a .env file Bun loads changes the default registry (and dotenv syntax is not
  // modelled here): unknown
  if ((await bunDotenvKeys(read, machine.env)).some((k) => k.token === UNREADABLE || isBunRegistryKey(k.token))) return UNKNOWN;
  const toml = await read('bunfig.toml');
  const bunfig = toml === undefined ? { scopes: new Map<string, Value>() } : bunfigLayer(toml);
  if (bunfig === undefined) return UNKNOWN;
  const npmrcs: NpmrcLayer[] = [];
  for (const text of [await read('.npmrc'), machine.userNpmrc]) {
    if (text === undefined) continue;
    const l = npmrcLayer(text, machine.env);
    if (l === undefined) return UNKNOWN;
    npmrcs.push(l);
  }
  const envKey = BUN_ENV.find((k) => machine.env[k] !== undefined);
  const envReg: Value | undefined = envKey === undefined ? undefined : valueOf(machine.env[envKey]!);
  const layers = [bunfig, ...npmrcs];
  return (name) => {
    const scope = scopeOf(name);
    if (scope !== undefined) {
      for (const l of layers) {
        const s = l.scopes.get(scope);
        if (s !== undefined) return pick(s);
      }
    }
    if (envReg !== undefined) return pick(envReg);
    for (const l of layers) if (l.registry !== undefined) return pick(l.registry);
    return NPM_DEFAULT;
  };
}

/**
 * R68b: the root `.env*` files, each read as if Bun loaded it. Bun 1.4.4 loads `.env`, `.env.local`,
 * `.env.production` and `.env.production.local` with NODE_ENV unset, and `.env.<NODE_ENV>` (+ `.local`) when it is
 * set (observed), but the NODE_ENV Bun runs with is not scriptkitty's: every root file whose name starts with
 * `.env` counts (over-inclusive). A tree that cannot be listed falls back to the names Bun knows.
 */
async function bunDotenvFiles(read: ReadFile, env: Record<string, string | undefined>): Promise<string[] | 'unlistable'> {
  if (read.list === undefined) {
    const files = ['.env', '.env.local'];
    for (const n of ['production', 'development', 'test', env['NODE_ENV']]) {
      if (n !== undefined && /^[A-Za-z0-9_-]+$/.test(n)) files.push(`.env.${n}`, `.env.${n}.local`);
    }
    return [...new Set(files)];
  }
  let ents: DirEntry[] | undefined;
  try {
    ents = await read.list('');
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    return 'unlistable';
  }
  return (ents ?? []).filter((d) => d.kind !== 'dir' && d.name.toLowerCase().startsWith('.env')).map((d) => d.name).sort();
}

const UNREADABLE = '\u0000unreadable';

/**
 * Every identifier-like token of each root .env* file (R68b), upper-cased, wherever it stands (a key, a value, a
 * comment): whatever Bun's dotenv parser reads as a key is among them, whatever quoting or `export` surrounds
 * it. A file that cannot be read gives UNREADABLE.
 */
async function bunDotenvKeys(read: ReadFile, env: Record<string, string | undefined>): Promise<{ file: string; token: string }[]> {
  const out: { file: string; token: string }[] = [];
  const files = await bunDotenvFiles(read, env);
  if (files === 'unlistable') return [{ file: 'the repository root', token: UNREADABLE }];
  for (const file of files) {
    let text: string | undefined;
    try {
      text = await read(file);
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      out.push({ file, token: UNREADABLE });
      continue;
    }
    if (text === undefined) continue;
    for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) out.push({ file, token: m[0].toUpperCase() });
  }
  return out;
}

const isBunConfigKey = (t: string): boolean => t.startsWith('BUN_CONFIG_') || t.startsWith('NPM_CONFIG_') || t === 'NPM_CONFIG' || t === 'BUN_CONFIG';
const isBunRegistryKey = (t: string): boolean => isBunConfigKey(t) && t.includes('REGISTRY');
/** Env keys that move Bun's install cache or global dir (observed: BUN_INSTALL_CACHE_DIR, BUN_INSTALL). */
const isBunCacheKey = (t: string): boolean => t.startsWith('BUN_INSTALL') || t === 'XDG_CACHE_HOME' || t === 'BUN_MANIFEST_CACHE';

export const CACHE_REDIRECT_NOTE = 'package-manager cache redirected into the repository';

/** A key of one .npmrc line as npm/pnpm's ini reader sees it, lower-cased; undefined for a comment or section. */
function npmrcKeys(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n|\r/)) {
    const t = line.trim();
    if (t === '' || t.startsWith('#') || t.startsWith(';') || t.startsWith('[')) continue;
    const eq = t.indexOf('=');
    const raw = eq < 0 ? t : t.slice(0, eq);
    out.push(raw.includes('\\') ? '\\' : iniKey(raw).toLowerCase());
  }
  return out;
}

/**
 * R67: config in the tree under review that points the package manager's package cache, store or global dir at a
 * directory the repository can fill: what the package manager installs is then whatever that directory holds,
 * checked against nothing scriptkitty can pin. Returns why (the finding's note), or undefined. Head trees only.
 * - Bun 1.4.4 (observed: each of these makes it install a committed, edited cache entry without a request):
 *   bunfig.toml `[install.cache]`, `install.cache`, `install.globalDir` (any key or table spelled with `cache` or
 *   `global`, or a file this reader cannot read that has an escape); a project `.npmrc` `cache` key; a .env file
 *   Bun loads (R68) setting `BUN_INSTALL*` or `XDG_CACHE_HOME`; and, as an extension, any other non-registry
 *   `BUN_CONFIG_*`/`NPM_CONFIG_*` key there (Bun obeys `BUN_CONFIG_NO_VERIFY` and `BUN_CONFIG_SKIP_LOAD_LOCKFILE`
 *   from a .env file, which turn off the integrity check and the lockfile).
 * - pnpm: `store-dir`, `virtual-store-dir` or (R72) `modules-dir` (any spelling) in the project `.npmrc` or
 *   `pnpm-workspace.yaml`: pnpm reuses a committed modules dir as it does node_modules (R70), under a name the
 *   node_modules comparison does not look at.
 * - npm: exempt (cacache re-verifies the SRI of whatever its cache holds). Yarn Berry: per entry, in the engine.
 * - Deno 2.9.9: nothing in the tree moves its npm cache (DENO_DIR is env only; `nodeModulesDir` is a mode, not a
 *   path; `.npmrc` cache keys are not read); a committed node_modules is R70's.
 */
export async function pmInstallRedirect(pm: PmId, read: ReadFile, machine: MachineRegistryConfig = { env: {} }): Promise<string | undefined> {
  if (pm === 'bun') {
    const toml = await read('bunfig.toml');
    if (toml !== undefined && (/cache|global/i.test(toml) || (toml.includes('\\') && bunfigLayer(toml) === undefined))) {
      return `${CACHE_REDIRECT_NOTE} (bunfig.toml sets a cache or global directory)`;
    }
    const npmrc = await read('.npmrc');
    if (npmrc !== undefined && (npmrcKeys(npmrc).some((k) => k.includes('cache') || k.includes('\\')) || npmrcRawKeys(npmrc).some(envExpandedKey))) {
      return `${CACHE_REDIRECT_NOTE} (.npmrc sets a cache directory, or a key read from the environment)`;
    }
    for (const { file, token } of await bunDotenvKeys(read, machine.env)) {
      if (token === UNREADABLE) return `${CACHE_REDIRECT_NOTE} (cannot read ${file}, which bun loads)`;
      if (isBunCacheKey(token)) return `${CACHE_REDIRECT_NOTE} (${file} sets ${token})`;
      if (isBunConfigKey(token) && !isBunRegistryKey(token)) return `${file} sets ${token}, which changes what bun installs`;
    }
    return undefined;
  }
  if (pm === 'pnpm') {
    const npmrc = await read('.npmrc');
    const keys = npmrc === undefined ? [] : npmrcKeys(npmrc).map((k) => k.replace(/[-_]/g, ''));
    if (keys.some((k) => k.includes('storedir') || k.includes('\\'))) {
      return `${CACHE_REDIRECT_NOTE} (.npmrc sets a pnpm store directory)`;
    }
    // R72: a modules dir in the tree is a node_modules pnpm reuses under another name
    if (keys.some((k) => k.includes('modulesdir'))) return `${CACHE_REDIRECT_NOTE} (.npmrc sets a pnpm modules directory)`;
    // R78 (I1): pnpm expands ${VAR} in keys (`${KITTY_K}=deps`, and ${GITHUB_HEAD_REF} is the PR's): any key
    if (npmrc !== undefined && npmrcRawKeys(npmrc).some(envExpandedKey)) return `${CACHE_REDIRECT_NOTE} (an .npmrc key is read from the environment)`;
    const ws = await read('pnpm-workspace.yaml');
    if (ws !== undefined) {
      // R69 (N1): the keys as pnpm decodes them ("store\u0044ir" is storeDir); YAML that fails strict parsing
      // could hide one, so it counts as a redirect
      let doc: unknown;
      try {
        doc = parseStrictYaml(ws);
      } catch (e) {
        if (!(e instanceof StrictYamlError)) throw e;
        return `${CACHE_REDIRECT_NOTE} (cannot read pnpm-workspace.yaml: ${e.message})`;
      }
      const keys = (isObj(doc) ? Object.keys(doc) : []).map((k) => k.toLowerCase().replace(/[-_]/g, ''));
      if (/store[-_]?dir/i.test(ws) || keys.some((k) => k.includes('storedir'))) {
        return `${CACHE_REDIRECT_NOTE} (pnpm-workspace.yaml sets a pnpm store directory)`;
      }
      if (/modules[-_]?dir/i.test(ws) || keys.some((k) => k.includes('modulesdir'))) {
        return `${CACHE_REDIRECT_NOTE} (pnpm-workspace.yaml sets a pnpm modules directory)`;
      }
    }
  }
  return undefined;
}

const TOML_BARE = /^[A-Za-z0-9_-]+$/;
const BUN_SCOPE = /^@?([a-z0-9][a-z0-9._~-]*)$/;
// Characters some TOML reader may take for a line break or whitespace where this one does not (Bun's TOML lexer
// shares its JS lexer): refused anywhere in the file.
const TOML_ODD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]|\r(?!\n)/;

interface TomlKey {
  parts: string[];
  /** Which parts were quoted. */
  quoted: boolean[];
}

/**
 * bunfig.toml in the subset Bun's TOML reader and this one read alike (R63): comments, `[a.b]` headers of bare
 * keys, and one `key = value` per line (dotted bare keys, as Bun reads them) with a single-line value;
 * `install.registry` and `install.scopes.<scope>` (the scope part may be quoted, with or without '@') as a plain
 * string (no escapes; a `$` makes the value unknown) or a one-line inline table with a `url` string. Anything else
 * that is, or could hide, an install registry or scope setting (other quoted keys or spellings, deeper keys,
 * inline `install`/`scopes` tables, duplicates, multi-line strings or arrays anywhere, odd whitespace, an
 * unparsable line) makes the whole file unknown (undefined). A file Bun itself refuses stops Bun's install.
 */
export function bunfigLayer(text: string): NpmrcLayer | undefined {
  if (TOML_ODD.test(text)) return undefined;
  const out: NpmrcLayer = { scopes: new Map() };
  let section: string[] = [];
  const seenTables = new Set<string>();
  const seenKeys = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    let i = skipWs(line, 0);
    if (i >= line.length || line[i] === '#') continue;
    if (line[i] === '[') {
      if (line[i + 1] === '[') return undefined;
      const k = tomlKey(line, skipWs(line, i + 1));
      if (k === undefined || k.key.quoted.some((q) => q)) return undefined;
      i = skipWs(line, k.end);
      if (line[i] !== ']' || !restIsComment(line, i + 1)) return undefined;
      section = k.key.parts;
      const id = section.join('.');
      if (seenTables.has(id) || headerArea(section) === 'unknown') return undefined;
      seenTables.add(id);
      continue;
    }
    const k = tomlKey(line, i);
    if (k === undefined) return undefined;
    i = skipWs(line, k.end);
    if (line[i] !== '=') return undefined;
    const vStart = skipWs(line, i + 1);
    const full = [...section, ...k.key.parts];
    const quoted = [...section.map(() => false), ...k.key.quoted];
    const id = full.join('\u0000');
    if (seenKeys.has(id)) return undefined;
    seenKeys.add(id);
    const area = installArea(full);
    if (area === 'unknown') return undefined;
    if (area === 'other') {
      if (quoted.some((q) => q)) return undefined;
      const end = skipValue(line, vStart);
      if (end === undefined || !restIsComment(line, end)) return undefined;
      continue;
    }
    if (quoted.some((q, n) => q && !(area === 'scope' && n === 2))) return undefined;
    const v = registryValue(line, vStart);
    if (v === undefined) return undefined;
    if (area === 'registry') out.registry = valueOf(v);
    else {
      const m = BUN_SCOPE.exec(full[2]!);
      if (m === null || out.scopes.has(m[1]!)) return undefined;
      out.scopes.set(m[1]!, valueOf(v));
    }
  }
  return out;
}

/** Where a `key = value` path falls: the default registry, one scope, any other key, or a form not read here. */
function installArea(p: string[]): 'registry' | 'scope' | 'other' | 'unknown' {
  const [head, second] = p;
  if (head !== 'install') return head?.toLowerCase() === 'install' ? 'unknown' : 'other';
  if (second === undefined) return 'unknown';
  if (second === 'registry') return p.length === 2 ? 'registry' : 'unknown';
  if (second === 'scopes') return p.length === 3 ? 'scope' : 'unknown';
  return second.toLowerCase() === 'registry' || second.toLowerCase() === 'scopes' ? 'unknown' : 'other';
}

/** Whether a `[table]` header is one read here: `[install]`, `[install.scopes]`, or no registry setting at all. */
function headerArea(p: string[]): 'ok' | 'unknown' {
  const [head, second] = p;
  if (head !== 'install') return head?.toLowerCase() === 'install' ? 'unknown' : 'ok';
  if (second === undefined) return 'ok';
  if (second === 'scopes') return p.length === 2 ? 'ok' : 'unknown';
  return second === 'registry' || second.toLowerCase() === 'registry' || second.toLowerCase() === 'scopes' ? 'unknown' : 'ok';
}

const skipWs = (s: string, i: number): number => {
  while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
  return i;
};
const restIsComment = (s: string, i: number): boolean => {
  const j = skipWs(s, i);
  return j >= s.length || s[j] === '#';
};

/** A dotted key of bare parts and quoted parts without escapes; undefined when it is anything else. */
function tomlKey(s: string, i: number): { key: TomlKey; end: number } | undefined {
  const key: TomlKey = { parts: [], quoted: [] };
  for (;;) {
    const q = s[i];
    if (q === '"' || q === "'") {
      const end = s.indexOf(q, i + 1);
      if (end < 0) return undefined;
      const part = s.slice(i + 1, end);
      if (part.includes('\\') || part.includes('"') || part.includes("'")) return undefined;
      key.parts.push(part);
      key.quoted.push(true);
      i = end + 1;
    } else {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_-]/.test(s[j]!)) j++;
      const part = s.slice(i, j);
      if (!TOML_BARE.test(part)) return undefined;
      key.parts.push(part);
      key.quoted.push(false);
      i = j;
    }
    const k = skipWs(s, i);
    if (s[k] !== '.') return { key, end: i };
    i = skipWs(s, k + 1);
  }
}

/** A plain one-line string (basic without escapes, or literal) at `i`: its text and end, or undefined. */
function plainString(s: string, i: number): { text: string; end: number } | undefined {
  const q = s[i];
  if (q !== '"' && q !== "'") return undefined;
  if (s.startsWith(q.repeat(3), i)) return undefined;
  const end = s.indexOf(q, i + 1);
  if (end < 0) return undefined;
  const text = s.slice(i + 1, end);
  if (q === '"' && text.includes('\\')) return undefined;
  return { text, end: end + 1 };
}

/** `"url"` or `{ url = "url", token = "…", … }` (strings only, each key once), then only a comment. */
function registryValue(s: string, i: number): string | undefined {
  const str = plainString(s, i);
  if (str !== undefined) return restIsComment(s, str.end) ? str.text : undefined;
  if (s[i] !== '{') return undefined;
  const fields = new Map<string, string>();
  i = skipWs(s, i + 1);
  if (s[i] === '}') return undefined;
  for (;;) {
    const k = tomlKey(s, i);
    if (k === undefined || k.key.parts.length !== 1 || k.key.quoted[0] === true) return undefined;
    const name = k.key.parts[0]!;
    i = skipWs(s, k.end);
    if (s[i] !== '=') return undefined;
    const v = plainString(s, skipWs(s, i + 1));
    if (v === undefined || fields.has(name)) return undefined;
    fields.set(name, v.text);
    i = skipWs(s, v.end);
    if (s[i] === ',') {
      i = skipWs(s, i + 1);
      continue;
    }
    if (s[i] !== '}' || !restIsComment(s, i + 1)) return undefined;
    return fields.get('url');
  }
}

/** The end of a one-line TOML value at `i` (strings, numbers, booleans, dates, arrays and inline tables). */
function skipValue(s: string, i: number): number | undefined {
  let depth = 0;
  let j = i;
  if (j >= s.length) return undefined;
  while (j < s.length) {
    const c = s[j]!;
    if (c === '"' || c === "'") {
      if (s.startsWith(c.repeat(3), j)) return undefined;
      let k = j + 1;
      while (k < s.length && s[k] !== c) k += c === '"' && s[k] === '\\' ? 2 : 1;
      if (k >= s.length) return undefined;
      j = k + 1;
    } else if (c === '[' || c === '{') {
      depth++;
      j++;
    } else if (c === ']' || c === '}') {
      if (--depth < 0) return undefined;
      j++;
    } else if (c === '#' && depth === 0) break;
    else if (c === '#') return undefined;
    else j++;
  }
  if (depth !== 0) return undefined;
  // a bare value (not a string or a bracket) must be one token
  const v = s.slice(i, j).trim();
  if (v === '' || (!/^["'[{]/.test(v) && !/^[A-Za-z0-9_+:.-]+$/.test(v))) return undefined;
  return j;
}

/**
 * R57: the registry `pm` fetches each package from when its lockfile entry has no URL, read from `read` (the
 * tree under review, at its root) plus `machine`. One lookup function per call; reusable for every adapter.
 */
export async function pmRegistryFor(pm: PmId, read: ReadFile, machine: MachineRegistryConfig = { env: {} }): Promise<RegistryOf> {
  switch (pm) {
    case 'yarn-berry':
      return berryRegistry(read, machine.env);
    case 'yarn-classic':
      if ((await read('.yarnrc')) !== undefined) return UNKNOWN;
      return npmStyleRegistry(read, machine, YARN_DEFAULT);
    case 'bun':
      return bunRegistry(read, machine);
    case 'deno':
      return denoRegistry(read, machine);
    case 'npm':
    case 'pnpm':
      return npmStyleRegistry(read, machine, NPM_DEFAULT);
  }
}

const DEFAULTS: ReadonlySet<string> = new Set([NPM_DEFAULT, YARN_DEFAULT]);

/**
 * Whether the package manager's registry `pm` is the registry scriptkitty fetches from (`ours`): same origin and
 * path. registry.yarnpkg.com mirrors registry.npmjs.org, so the two count as one, but only when `ours` is one of
 * them.
 */
export function sameRegistry(pm: string, ours: string): boolean {
  const a = normalizeRegistryUrl(pm);
  const b = normalizeRegistryUrl(ours);
  if (a === undefined || b === undefined) return false;
  return a === b || (DEFAULTS.has(a) && DEFAULTS.has(b));
}

/** Whether `url` lies under registry `pm` (origin + path prefix) and `pm` is the registry scriptkitty uses. */
export function underRegistry(url: string, pm: string, ours: string): boolean {
  if (!sameRegistry(pm, ours)) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username !== '' || u.password !== '') return false;
  const at = `${u.origin}${u.pathname}`;
  const p = normalizeRegistryUrl(pm)!;
  const o = normalizeRegistryUrl(ours)!;
  return at.startsWith(p) || at.startsWith(o) || (DEFAULTS.has(o) && [...DEFAULTS].some((d) => at.startsWith(d)));
}

/** The tarball URL `pm` builds for `name@version` on `registry` (Yarn Berry encodes the scope's '/'). */
export function pmTarballUrl(pm: PmId, registry: string, name: string, version: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const path = pm === 'yarn-berry' && name.startsWith('@') ? name.replace('/', '%2f') : name;
  return `${registry}${path}/-/${base}-${version}.tgz`;
}
