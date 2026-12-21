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
 * - npm, pnpm, Bun, Deno (npm config): `@scope:registry`, then `registry`, each from env (`npm_config_registry`),
 *   the project `.npmrc`, then the user `.npmrc`; default https://registry.npmjs.org. Keys are read as the `ini`
 *   package reads them (quotes, comments, a `[]` suffix); any but the canonical spelling of a registry key makes
 *   the file unknown (NC1). The engine consults this only for SRI-less entries without a URL (R59: Bun, Deno). Bun's `bunfig.toml` is not
 *   read: its presence makes every registry unknown.
 * - Yarn classic: its `.yarnrc` is not read: its presence makes every registry unknown; else as npm, with the
 *   default https://registry.yarnpkg.com.
 */
import type { PmId } from '../core/model.js';
import type { ReadFile } from '../util/fsread.js';
import { isObj, parseStrictYaml } from '../util/yamlstrict.js';

/** Machine config the package manager and scriptkitty share (never from the tree under review). */
export interface MachineRegistryConfig {
  env: Record<string, string | undefined>;
  /** The user's npm config text (~/.npmrc), as scriptkitty reads it. */
  userNpmrc?: string;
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
      if ((await read('bunfig.toml')) !== undefined) return UNKNOWN;
      return npmStyleRegistry(read, machine, NPM_DEFAULT);
    case 'npm':
    case 'pnpm':
    case 'deno':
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
