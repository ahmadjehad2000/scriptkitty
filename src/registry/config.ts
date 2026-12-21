import { readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { UsageError } from '../core/model.js';
import type { ReadFile } from '../util/fsread.js';

export interface RegistryConfig {
  registryFor(name: string): string;
  authHeaderFor(url: string): string | undefined;
  /** Allowlisted `${VAR}` references that were unset or empty (auth line ignored). */
  missingEnv: string[];
  /** Non-allowlisted `${VAR}` references; those auth lines are ignored. Names only, never values. */
  ignoredEnv: string[];
}

export interface RegistryConfigOptions {
  /** File contents, no filesystem access here. `npmrc` is in precedence order (project, then user). */
  files: { npmrc?: string[]; yarnrc?: string };
  env: Record<string, string | undefined>;
  /** `--registry` flag. */
  override?: string;
}

const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';
const ENV_REF = /\$\{([^}]*)\}/g;
const ENV_NAME = /^[A-Za-z0-9_]+$/;
const DEFAULT_ALLOWED_ENV = ['NPM_TOKEN', 'NODE_AUTH_TOKEN', 'NPM_AUTH_TOKEN', 'YARN_NPM_AUTH_TOKEN'];

interface Cred {
  token?: string;
  auth?: string;
  username?: string;
  password?: string;
  ident?: string;
}

interface Source {
  registry?: string;
  scopes: Map<string, string>;
  /** key: see credKey() */
  creds: Map<string, Cred>;
}

/**
 * Pure: takes file contents and env, does no I/O.
 *
 * Only `${NAME}` references are expanded, and only for allowlisted names:
 * NPM_TOKEN, NODE_AUTH_TOKEN, NPM_AUTH_TOKEN, YARN_NPM_AUTH_TOKEN, plus names
 * listed (comma-separated) in the SCRIPTKITTY_AUTH_ENV env var. A config file
 * can come from a pull request, so it must not be able to read arbitrary CI
 * secrets into a request header. Any other `${NAME}` makes that line yield no
 * auth and NAME is recorded in `ignoredEnv`; an allowlisted name that is unset
 * or empty is recorded in `missingEnv`. Other `${...}` syntax (defaults,
 * empty, odd names) leaves the line unresolved without recording anything
 * unless the name part parses. Tokens go only to the host, port and path
 * prefix of their key, and over http only if a configured registry is http.
 */
export function loadRegistryConfig(opts: RegistryConfigOptions): RegistryConfig {
  const missing = new Set<string>();
  const ignored = new Set<string>();
  const allowed = new Set(DEFAULT_ALLOWED_ENV);
  for (const n of (opts.env['SCRIPTKITTY_AUTH_ENV'] ?? '').split(',')) {
    const t = n.trim();
    if (ENV_NAME.test(t)) allowed.add(t);
  }
  const expand = (raw: string): string | undefined => {
    let ok = true; // sticky: any unresolved reference voids the whole value
    const out = raw.replace(ENV_REF, (_m, name: string) => {
      if (!ENV_NAME.test(name)) {
        const base = /^([A-Za-z0-9_]+)(:?[-+?=].*)?$/.exec(name);
        if (base?.[1] !== undefined) ignored.add(base[1]);
        ok = false;
        return '';
      }
      if (!allowed.has(name)) {
        ignored.add(name);
        ok = false;
        return '';
      }
      const v = opts.env[name];
      if (v === undefined || v === '') {
        missing.add(name);
        ok = false;
        return '';
      }
      return v;
    });
    // An unterminated `${` is unrecognised syntax: leave the value unresolved.
    return ok && !out.includes('${') ? out : undefined;
  };

  const npmrcSources = (opts.files.npmrc ?? []).map((t) => parseNpmrc(t, expand));
  const yarn = opts.files.yarnrc === undefined ? emptySource() : parseYarnrc(opts.files.yarnrc, expand);
  const project = npmrcSources[0];
  const users = npmrcSources.slice(1);

  // Precedence: override > env > project .npmrc > yarnrc > user .npmrc > default
  const envRegistry = normalizeRegistry(opts.env['NPM_CONFIG_REGISTRY'] ?? opts.env['npm_config_registry']);
  const defaultRegistry =
    normalizeRegistry(opts.override) ??
    envRegistry ??
    project?.registry ??
    yarn.registry ??
    users.find((s) => s.registry !== undefined)?.registry ??
    DEFAULT_REGISTRY;

  // Scoped registries follow npm semantics: a configured scope beats --registry/env.
  const scoped = new Map<string, string>();
  for (const s of [...(project ? [project] : []), yarn, ...users]) {
    for (const [scope, url] of s.scopes) if (!scoped.has(scope)) scoped.set(scope, url);
  }

  const creds = new Map<string, Cred>();
  for (const s of [...(project ? [project] : []), yarn, ...users]) {
    for (const [key, c] of s.creds) {
      const have = creds.get(key) ?? {};
      for (const f of ['token', 'auth', 'username', 'password', 'ident'] as const) {
        if (have[f] === undefined && c[f] !== undefined) have[f] = c[f];
      }
      creds.set(key, have);
    }
  }

  const httpHosts = new Set<string>();
  for (const r of [defaultRegistry, ...scoped.values()]) {
    const u = new URL(r);
    if (u.protocol === 'http:') httpHosts.add(`${u.hostname}:${u.port || '80'}`);
  }

  // Credentials are held only in this closure, never as enumerable fields.
  const config: RegistryConfig = {
    registryFor(name: string): string {
      if (name.startsWith('@')) {
        const slash = name.indexOf('/');
        const scope = slash === -1 ? name : name.slice(0, slash);
        const hit = scoped.get(scope);
        if (hit !== undefined) return hit;
      }
      return defaultRegistry;
    },
    authHeaderFor(url: string): string | undefined {
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        return undefined;
      }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
      if (u.username !== '' || u.password !== '') return undefined;
      const reqPath = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
      let best: { len: number; cred: Cred } | undefined;
      for (const [key, cred] of creds) {
        const k = parseKey(key);
        if (k.hostname !== u.hostname) continue;
        const reqScheme = u.protocol === 'https:' ? 'https' : 'http';
        if (k.scheme !== undefined && k.scheme !== reqScheme) continue;
        if ((k.port ?? defaultPort(reqScheme)) !== (u.port || defaultPort(reqScheme))) continue;
        // Never send a token over plain http unless the user configured an http registry for that host:port.
        if (reqScheme === 'http' && k.scheme !== 'http' && !httpHosts.has(`${u.hostname}:${u.port || '80'}`)) continue;
        if (!reqPath.startsWith(k.path)) continue;
        if (best === undefined || k.path.length > best.len) best = { len: k.path.length, cred };
      }
      return best === undefined ? undefined : headerFor(best.cred);
    },
    missingEnv: [...missing].sort(),
    ignoredEnv: [...ignored].sort(),
  };
  Object.defineProperty(config, 'toString', { value: () => '[RegistryConfig]', enumerable: false });
  return config;
}

export interface RegistryConfigFromDiskOptions {
  /** Project checkout; a user config file inside it is the pull request's, so it is skipped. */
  cwd: string;
  /**
   * Process environment. The home directory is `HOME`, then `USERPROFILE`, then os.homedir();
   * `NPM_CONFIG_USERCONFIG` (or `npm_config_userconfig`) replaces `~/.npmrc`. Both are set by
   * whoever runs the tool, never by the repository.
   */
  env: Record<string, string | undefined>;
  /** `--registry` flag. */
  override?: string;
  /**
   * Reads the project's `.npmrc` and `.yarnrc.yml`. R21(b): under `--base` the CLI passes the base
   * ref's reader (trusted config), so a pull request cannot redirect the registry or plant tokens.
   */
  projectRead: ReadFile;
}

const realOr = (p: string): Promise<string> => realpath(p).catch(() => resolve(p));
const nonEmpty = (s: string | undefined): string | undefined => (s === undefined || s === '' ? undefined : s);

/** Whether `file` (after resolving symlinks) is `dir` or inside it. */
async function isInside(file: string, dir: string): Promise<boolean> {
  const [f, d] = await Promise.all([realOr(file), realOr(dir)]);
  return f === d || f.startsWith(d.endsWith(sep) ? d : d + sep);
}

/**
 * Where the user npm config is: NPM_CONFIG_USERCONFIG (either case) when set, else `<home>/.npmrc`; and
 * whether that is a file other than `<home>/.npmrc` (R77: Deno reads only the latter).
 */
export function userNpmrcFile(cwd: string, env: Record<string, string | undefined>): { file: string | undefined; notHome: boolean } {
  const home = nonEmpty(env['HOME']) ?? nonEmpty(env['USERPROFILE']) ?? homedir();
  const homeFile = home === '' ? undefined : join(home, '.npmrc');
  const custom = nonEmpty(env['NPM_CONFIG_USERCONFIG']) ?? nonEmpty(env['npm_config_userconfig']);
  if (custom === undefined) return { file: homeFile, notHome: false };
  const file = custom === '~' || custom.startsWith('~/') ? join(home, custom.slice(1)) : resolve(cwd, custom);
  return { file, notHome: homeFile === undefined || resolve(file) !== resolve(homeFile) };
}

/**
 * The user's own npm config (trusted; may be a symlink into a dotfiles repo). Missing → undefined.
 * Skipped when it lies inside the checkout: then it is a repository file, e.g. HOME = checkout.
 */
export async function readUserNpmrc(cwd: string, env: Record<string, string | undefined>): Promise<string | undefined> {
  const { file } = userNpmrcFile(cwd, env);
  if (file === undefined) return undefined;
  if (await isInside(file, cwd)) return undefined;
  try {
    return await readFile(file, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw new UsageError(`cannot read the user npm config: ${code ?? 'error'}`);
  }
}

/** Project `.npmrc` / `.yarnrc.yml` via `projectRead`, then the user npm config; see loadRegistryConfig. */
export async function loadRegistryConfigFromDisk(o: RegistryConfigFromDiskOptions): Promise<RegistryConfig> {
  const [project, yarnrc, user] = await Promise.all([
    o.projectRead('.npmrc'),
    o.projectRead('.yarnrc.yml'),
    readUserNpmrc(o.cwd, o.env),
  ]);
  // npmrc[0] is the project slot: keep it (empty) when absent so the user file stays below .yarnrc.yml.
  const npmrc = [project ?? '', ...(user !== undefined ? [user] : [])];
  return loadRegistryConfig({
    files: { npmrc, ...(yarnrc !== undefined ? { yarnrc } : {}) },
    env: o.env,
    ...(o.override !== undefined ? { override: o.override } : {}),
  });
}

function emptySource(): Source {
  return { scopes: new Map(), creds: new Map() };
}

function headerFor(c: Cred): string | undefined {
  if (c.token !== undefined && c.token !== '') return `Bearer ${c.token}`;
  if (c.auth !== undefined && c.auth !== '') return `Basic ${c.auth}`;
  if (c.ident !== undefined && c.ident !== '') return `Basic ${Buffer.from(c.ident).toString('base64')}`;
  if (c.username !== undefined && c.password !== undefined) {
    const pw = Buffer.from(c.password, 'base64').toString('utf8');
    return `Basic ${Buffer.from(`${c.username}:${pw}`).toString('base64')}`;
  }
  return undefined;
}

function normalizeRegistry(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if (t === '') return undefined;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
  if (u.username !== '' || u.password !== '') return undefined;
  const s = u.href;
  return s.endsWith('/') ? s : `${s}/`;
}

function defaultPort(scheme: 'http' | 'https'): string {
  return scheme === 'https' ? '443' : '80';
}

/**
 * Normalise an auth key (`//host:port/path/` or a full URL) to
 * `scheme<TAB>hostname<TAB>port<TAB>path/`. Scheme and port are empty when the
 * key does not state them; the port is taken from the raw text so an explicit
 * `:443` is not lost to URL normalisation.
 */
function credKey(raw: string): string | undefined {
  const t = raw.trim();
  const m = /^(?:(https?):)?\/\/([^/?#]*)(\/[^?#]*)?$/i.exec(t);
  if (m === null || m[2] === undefined || m[2].includes('@')) return undefined;
  const scheme = m[1]?.toLowerCase() ?? '';
  const port = /:(\d+)$/.exec(m[2])?.[1] ?? '';
  let u: URL;
  try {
    u = new URL(`https://${m[2]}${m[3] ?? '/'}`);
  } catch {
    return undefined;
  }
  if (u.hostname === '') return undefined;
  const path = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
  return `${scheme}\t${u.hostname}\t${port}\t${path}`;
}

function parseKey(key: string): { scheme?: 'http' | 'https'; hostname: string; port?: string; path: string } {
  const [scheme = '', hostname = '', port = '', path = '/'] = key.split('\t');
  const out: { scheme?: 'http' | 'https'; hostname: string; port?: string; path: string } = { hostname, path };
  if (scheme === 'http' || scheme === 'https') out.scheme = scheme;
  if (port !== '') out.port = port;
  return out;
}

/** Drop ` # c` / ` ; c` (whitespace-preceded) outside quotes, like ini. */
function stripInlineComment(v: string): string {
  let quote = '';
  for (let i = 0; i < v.length; i++) {
    const ch = v[i] as string;
    if (quote !== '') {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if ((ch === '#' || ch === ';') && i > 0 && /\s/.test(v[i - 1] as string)) return v.slice(0, i).trimEnd();
  }
  return v;
}

function unquote(v: string): string {
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) return v.slice(1, -1);
  return v;
}

function parseNpmrc(text: string, expand: (s: string) => string | undefined): Source {
  const s = emptySource();
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t === '' || t.startsWith('#') || t.startsWith(';')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim();
    const value = expand(unquote(stripInlineComment(t.slice(eq + 1).trim())));
    if (value === undefined) continue;
    if (key === 'registry') {
      const r = normalizeRegistry(value);
      if (r !== undefined) s.registry = r;
    } else if (key.startsWith('@') && key.endsWith(':registry')) {
      const r = normalizeRegistry(value);
      if (r !== undefined) s.scopes.set(key.slice(0, -':registry'.length), r);
    } else if (key.startsWith('//')) {
      const colon = key.lastIndexOf(':');
      if (colon <= 1) continue;
      const field = key.slice(colon + 1);
      const k = credKey(key.slice(0, colon));
      if (k === undefined) continue;
      const cred = s.creds.get(k) ?? {};
      if (field === '_authToken') cred.token = value;
      else if (field === '_auth') cred.auth = value;
      else if (field === 'username') cred.username = value;
      else if (field === '_password') cred.password = value;
      else continue;
      s.creds.set(k, cred);
    }
  }
  return s;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function parseYarnrc(text: string, expand: (s: string) => string | undefined): Source {
  const s = emptySource();
  let doc: unknown;
  try {
    doc = parseYaml(text, { maxAliasCount: 0, logLevel: 'silent' });
  } catch {
    return s;
  }
  if (!isRecord(doc)) return s;

  const addCred = (url: string | undefined, c: Record<string, unknown>): void => {
    if (url === undefined) return;
    const k = credKey(url);
    if (k === undefined) return;
    const cred = s.creds.get(k) ?? {};
    const tok = str(c['npmAuthToken']);
    const ident = str(c['npmAuthIdent']);
    const t = tok === undefined ? undefined : expand(tok);
    const i = ident === undefined ? undefined : expand(ident);
    if (t !== undefined) cred.token = t;
    if (i !== undefined) cred.ident = i;
    s.creds.set(k, cred);
  };

  const rawServer = str(doc['npmRegistryServer']);
  const server = rawServer === undefined ? undefined : normalizeRegistry(expand(rawServer));
  if (server !== undefined) s.registry = server;
  addCred(server ?? DEFAULT_REGISTRY, doc);

  const scopes = doc['npmScopes'];
  if (isRecord(scopes)) {
    for (const [scope, v] of Object.entries(scopes)) {
      if (!isRecord(v)) continue;
      const raw = str(v['npmRegistryServer']);
      const url = raw === undefined ? undefined : normalizeRegistry(expand(raw));
      if (url !== undefined) s.scopes.set(`@${scope}`, url);
      addCred(url ?? server ?? DEFAULT_REGISTRY, v);
    }
  }

  const regs = doc['npmRegistries'];
  if (isRecord(regs)) {
    for (const [url, v] of Object.entries(regs)) {
      if (isRecord(v)) addCred(url, v);
    }
  }
  return s;
}
