import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Test oracle: Yarn 4.19.0's own code from its single-file bundle (devDependency @yarnpkg/cli-dist, no install
// scripts, no dependencies). The bundle ends by running the CLI; that one call is replaced by an export of
// `getPluginConfiguration()`, whose `modules` map holds @yarnpkg/core, @yarnpkg/parsers and every bundled
// plugin (the same objects Yarn hands to third-party plugins). Nothing is installed, fetched or built.
const require = createRequire(import.meta.url);
const cliPath = require.resolve('@yarnpkg/cli-dist/bin/yarn.js');
const MAIN = 'SO(process.argv.slice(2),{cwd:V.cwd(),selfPath:ye.toPortablePath(ye.resolve(process.argv[1])),pluginConfiguration:rI()});';

type Mod = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Loaded {
  plugins: Set<string>;
  modules: Map<string, Mod>;
}
let loaded: Loaded | undefined;

function load(): Loaded {
  if (loaded) return loaded;
  const src = readFileSync(cliPath, 'utf8');
  if (!src.includes(MAIN)) throw new Error('unexpected @yarnpkg/cli-dist bundle layout');
  const NodeModule = require('node:module') as {
    new (id: string): { filename: string; paths: string[]; exports: unknown; _compile(s: string, f: string): void };
    _nodeModulePaths(p: string): string[];
  };
  const m = new NodeModule(cliPath);
  m.filename = cliPath;
  m.paths = NodeModule._nodeModulePaths(cliPath.replace(/[^/\\]*$/, ''));
  m._compile(src.replace(/^#!.*\n/, '').replace(MAIN, 'module.exports=rI();'), cliPath);
  loaded = m.exports as Loaded;
  return loaded;
}

/** A bundled module by package name (e.g. `@yarnpkg/plugin-npm`). */
export const berryModule = (name: string): Mod => mod(name);

const mod = (name: string): Mod => {
  const m = load().modules.get(name);
  if (m === undefined) throw new Error(`bundle has no ${name}`);
  return m;
};

/** Berry's parseSyml (what Project.setupResolutions and the rc loader use). Throws when Yarn throws. */
export function berryParseSyml(text: string): unknown {
  return mod('@yarnpkg/parsers')['parseSyml'](text);
}

/** Berry's own regex: text it sends to its legacy (Yarn 1) PEG parser instead of js-yaml. */
export const BERRY_LEGACY_V1 = /^(#.*(\r?\n))*?#\s+yarn\s+lockfile\s+v1\r?\n/i;

export const structUtils = (): Mod => mod('@yarnpkg/core')['structUtils'];

export interface BerryPackage {
  name: string;
  reference: string;
  version: string | null;
  linkType: string;
}

export interface BerryRead {
  /** locator (`name@reference`) -> package, as Project.originalPackages holds them */
  packages: Map<string, BerryPackage>;
  /** key descriptor (`name@range`, after Yarn's own normalization) -> locator */
  resolutions: Map<string, string>;
  lockfileVersion: unknown;
}

let configuration: Mod | undefined;
async function config(): Promise<Mod> {
  if (configuration) return configuration;
  const core = mod('@yarnpkg/core');
  const fslib = mod('@yarnpkg/fslib');
  const dir = mkdtempSync(join(tmpdir(), 'kitty-berry-cfg-'));
  try {
    // the bundled plugins, activated as Configuration.find does for `pluginConfiguration.plugins`
    const plugins = new Map<string, unknown>();
    for (const name of load().plugins) {
      const m = mod(name);
      plugins.set(name, m['default'] ?? m);
    }
    const cwd = fslib['npath'].toPortablePath(dir);
    configuration = core['Configuration'].create(cwd, cwd, plugins) as Mod;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return configuration!;
}

/**
 * Yarn's reading of a yarn.lock: the real Project.prototype.setupResolutions, run on a minimal project
 * object whose cwd holds `text` as yarn.lock. Throws when Yarn throws.
 */
export async function berryRead(text: string): Promise<BerryRead> {
  const core = mod('@yarnpkg/core');
  const fslib = mod('@yarnpkg/fslib');
  const su = structUtils();
  const dir = mkdtempSync(join(tmpdir(), 'kitty-berry-'));
  try {
    writeFileSync(join(dir, 'yarn.lock'), text);
    const project: Record<string, unknown> = {
      cwd: fslib['npath'].toPortablePath(dir),
      configuration: await config(),
      storedChecksums: new Map(),
      originalPackages: new Map(),
    };
    await core['Project'].prototype.setupResolutions.call(project);
    const byHash = new Map<string, string>();
    const packages = new Map<string, BerryPackage>();
    for (const p of (project['originalPackages'] as Map<string, Mod>).values()) {
      const loc = su['stringifyLocator'](p);
      byHash.set(p['locatorHash'], loc);
      packages.set(loc, { name: su['stringifyIdent'](p), reference: p['reference'], version: p['version'], linkType: p['linkType'] });
    }
    const resolutions = new Map<string, string>();
    const descs = project['storedDescriptors'] as Map<string, Mod>;
    for (const [dh, lh] of project['storedResolutions'] as Map<string, string>) {
      resolutions.set(su['stringifyDescriptor'](descs.get(dh)), byHash.get(lh)!);
    }
    return { packages, resolutions, lockfileVersion: project['lockfileLastVersion'] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The fetcher class Yarn's MultiFetcher picks for `name@reference` (first `supports`), by plugin export name. */
export async function berryFetcher(locator: string): Promise<string | null> {
  const conf = await config();
  const loc = structUtils()['parseLocator'](locator, true);
  const fetchers = conf['makeFetcher']().fetchers as Mod[];
  const f = fetchers.find((x) => x['supports'](loc, {}));
  return f === undefined ? null : className(f.constructor);
}

/** The resolver class Yarn's MultiResolver picks for a descriptor (no workspaces in the project). */
export async function berryResolver(descriptor: string): Promise<string | null> {
  const conf = await config();
  const d = structUtils()['parseDescriptor'](descriptor, true);
  const opts = { project: { tryWorkspaceByDescriptor: () => null, configuration: conf } };
  const resolvers = conf['makeResolver']().resolvers as Mod[];
  const r = resolvers.find((x) => x['supportsDescriptor'](d, opts));
  return r === undefined ? null : className(r.constructor);
}

/** A readable name for a bundled fetcher/resolver class (the bundle is minified). */
const className = (c: unknown): string => names().get(c) ?? 'unknown';

let classNames: Map<unknown, string> | undefined;
function names(): Map<unknown, string> {
  if (classNames) return classNames;
  classNames = new Map();
  const core = mod('@yarnpkg/core');
  for (const k of ['VirtualFetcher', 'WorkspaceFetcher', 'WorkspaceResolver', 'LockfileResolver']) classNames.set(core[k], k);
  for (const [plugin, m] of load().modules) {
    if (!plugin.startsWith('@yarnpkg/plugin-')) continue;
    for (const [k, v] of Object.entries(m)) if (typeof v === 'function' && /(Fetcher|Resolver)$/.test(k)) classNames.set(v, k);
    const def = m['default'] as { fetchers?: unknown[]; resolvers?: unknown[] } | undefined;
    for (const f of def?.fetchers ?? []) if (!classNames.has(f)) classNames.set(f, `${plugin.slice('@yarnpkg/plugin-'.length)}:fetcher`);
    for (const r of def?.resolvers ?? []) if (!classNames.has(r)) classNames.set(r, `${plugin.slice('@yarnpkg/plugin-'.length)}:resolver`);
  }
  return classNames;
}

/**
 * Whether Yarn 4.19.0 runs the postinstall of `name@version` (an npm package, hard-linked): the real
 * Project.getDependencyMeta on a project whose root manifest is `rootManifest`, then the real
 * jsInstallUtils.extractBuildRequest with enableScripts as given. 'manifest-error' when Yarn rejects the manifest.
 */
export function berryBuildAllowed(rootManifest: string, enableScripts: boolean, name: string, version: string): boolean | 'manifest-error' {
  const core = mod('@yarnpkg/core');
  const su = structUtils();
  let manifest: Mod;
  try {
    manifest = core['Manifest'].fromText(rootManifest);
  } catch {
    return 'manifest-error';
  }
  const locator = su['makeLocator'](su['parseIdent'](name), `npm:${version}`);
  const meta = core['Project'].prototype.getDependencyMeta.call({ topLevelWorkspace: { manifest } }, locator, version);
  const pkg = { ...locator, version, linkType: 'HARD', conditions: null, languageName: 'node' };
  const fetched = { manifest: { scripts: new Map([['postinstall', 'node x.js']]) }, misc: { hasBindingGyp: false } };
  const configuration = { get: (k: string) => (k === 'enableScripts' ? enableScripts : undefined) };
  const req = berryModule('@yarnpkg/plugin-pnp')['jsInstallUtils'].extractBuildRequest(pkg, fetched, meta, { configuration });
  return req !== null && req.skipped === false;
}
