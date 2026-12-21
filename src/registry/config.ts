import { parse as parseYaml } from 'yaml';

export interface RegistryConfig {
  registryFor(name: string): string;
  authHeaderFor(url: string): string | undefined;
  missingEnv: string[];
}

export interface RegistryConfigOptions {
  /** File contents, no filesystem access here. `npmrc` is in precedence order (project, then user). */
  files: { npmrc?: string[]; yarnrc?: string };
  env: Record<string, string | undefined>;
  /** `--registry` flag. */
  override?: string;
}

const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';
const ENV_REF = /\$\{([A-Za-z0-9_]+)\}/g;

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
  /** key: `host/path/` normalised (lowercase host, trailing slash, no scheme) */
  creds: Map<string, Cred>;
}

export function loadRegistryConfig(opts: RegistryConfigOptions): RegistryConfig {
  const missing = new Set<string>();
  const expand = (raw: string): string | undefined => {
    let ok = true;
    const out = raw.replace(ENV_REF, (_m, name: string) => {
      const v = opts.env[name];
      if (v === undefined || v === '') {
        missing.add(name);
        ok = false;
        return '';
      }
      return v;
    });
    return ok ? out : undefined;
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
        const k = splitKey(key, u.protocol);
        if (k === undefined || k.host !== u.host) continue;
        if (!reqPath.startsWith(k.path)) continue;
        if (best === undefined || k.path.length > best.len) best = { len: k.path.length, cred };
      }
      return best === undefined ? undefined : headerFor(best.cred);
    },
    missingEnv: [...missing].sort(),
  };
  Object.defineProperty(config, 'toString', { value: () => '[RegistryConfig]', enumerable: false });
  return config;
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

/** Normalise an auth key (`//host:port/path/` or a full URL) to `host/path/` with lowercase host. */
function credKey(raw: string): string | undefined {
  let t = raw.trim();
  if (t.startsWith('//')) t = `https:${t}`;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return undefined;
  }
  if (u.host === '') return undefined;
  const path = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
  return `${u.protocol}${u.host}${path}`;
}

/** Re-split a stored key against the request scheme so default ports compare equal. */
function splitKey(key: string, protocol: string): { host: string; path: string } | undefined {
  try {
    const rest = key.slice(key.indexOf(':') + 1);
    const u = new URL(`${protocol}${rest}`);
    return { host: u.host, path: u.pathname };
  } catch {
    return undefined;
  }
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
    const value = expand(unquote(t.slice(eq + 1).trim()));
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
