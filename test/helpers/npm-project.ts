import { createHash } from 'node:crypto';
/**
 * Builds a small npm project (package.json files, package-lock.json v3, optional pin file) from
 * scenario dependencies, the way npm would lay it out: root deps hoisted first, then workspace deps
 * hoisted when the root slot is free or holds the same version, otherwise nested under the member.
 */
import { analyzePackage } from '../../src/core/fingerprinter.js';
import type { Analyzed } from '../../src/core/model.js';
import { addPin, emptyPins, serializePins } from '../../src/core/pins.js';
import { npmAdapter } from '../../src/lockfiles/npm.js';
import type { RegistryClient } from '../../src/registry/client.js';
import type { ReadFile } from '../../src/util/fsread.js';
import type { FakePkg } from '../fake-registry/server.js';
import type { Dep, WorkspaceMember } from '../scenarios.js';

/** Placeholder registry written into committed fixtures; tests point it at the fake registry. */
export const FIXTURE_REGISTRY = 'https://registry.kitty-fixture.invalid/';
const GIT_BASE = 'git+ssh://git@git.kitty-fixture.invalid/kitty-fixture/';
const SCOPE = '@kitty-fixture/';
const PIN_DATE = new Date('2026-12-21T00:00:00.000Z');

export type Files = Record<string, string>;

export interface ProjectInput {
  registry: FakePkg[];
  workspaces?: Record<string, WorkspaceMember>;
  deps: Dep[];
  /** Names approved in package.json#allowScripts. */
  allowScripts?: string[];
  pinFile?: string;
  /** Tarball URL and SRI for a registry package. */
  dist(name: string, version: string): { tarball: string; integrity: string };
}

const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const baseName = (name: string): string => name.slice(name.lastIndexOf('/') + 1);
const INSTALL = ['preinstall', 'install', 'postinstall'];
const hasInstall = (scripts: Record<string, string> | undefined): boolean =>
  scripts !== undefined && INSTALL.some((k) => k in scripts);
const gitUrl = (d: Dep): string => `${GIT_BASE}${baseName(d.name)}.git#${d.gitCommit!}`;
const spec = (d: Dep): string => (d.gitCommit !== undefined ? gitUrl(d) : d.version);

export function npmProject(p: ProjectInput): Files {
  const files: Files = {};
  const members = Object.keys(p.workspaces ?? {});
  const declared = (w: string | undefined): Record<string, string> | undefined => {
    const ds = p.deps.filter((d) => d.workspace === w);
    return ds.length === 0 ? undefined : Object.fromEntries(ds.map((d) => [d.name, spec(d)]));
  };

  const root: Record<string, unknown> = { name: `${SCOPE}root`, version: '1.0.0', private: true };
  if (members.length > 0) root['workspaces'] = members.map((w) => `packages/${w}`);
  const rootDeps = declared(undefined);
  if (rootDeps) root['dependencies'] = rootDeps;
  if (p.allowScripts) root['allowScripts'] = Object.fromEntries(p.allowScripts.map((n) => [n, true]));
  files['package.json'] = json(root);

  const lockRoot: Record<string, unknown> = { name: root['name'], version: root['version'] };
  if (root['workspaces']) lockRoot['workspaces'] = root['workspaces'];
  if (rootDeps) lockRoot['dependencies'] = rootDeps;
  const packages: Record<string, unknown> = { '': lockRoot };

  for (const w of members) {
    const m = p.workspaces![w]!;
    const pj: Record<string, unknown> = { name: `${SCOPE}${w}`, version: '1.0.0' };
    if (m.scripts) pj['scripts'] = m.scripts;
    const deps = declared(w);
    if (deps) pj['dependencies'] = deps;
    files[`packages/${w}/package.json`] = json(pj);
    packages[`node_modules/${SCOPE}${w}`] = { resolved: `packages/${w}`, link: true };
    const entry: Record<string, unknown> = { name: pj['name'], version: pj['version'] };
    if (deps) entry['dependencies'] = deps;
    if (hasInstall(m.scripts)) entry['hasInstallScript'] = true;
    packages[`packages/${w}`] = entry;
  }

  const hoisted = new Map<string, string>();
  const ordered = [...p.deps.filter((d) => d.workspace === undefined), ...p.deps.filter((d) => d.workspace !== undefined)];
  for (const d of ordered) {
    let key = `node_modules/${d.name}`;
    const at = hoisted.get(d.name);
    if (at === d.version) continue;
    if (at !== undefined) key = `packages/${d.workspace!}/node_modules/${d.name}`;
    else hoisted.set(d.name, d.version);
    packages[key] = lockEntry(p, d);
  }

  const sorted = Object.fromEntries(Object.keys(packages).sort().map((k) => [k, packages[k]]));
  files['package-lock.json'] = json({ name: root['name'], version: root['version'], lockfileVersion: 3, requires: true, packages: sorted });
  if (p.pinFile !== undefined) files['scriptkitty.lock.json'] = p.pinFile;
  return files;
}

function lockEntry(p: ProjectInput, d: Dep): Record<string, unknown> {
  if (d.gitCommit !== undefined) return { version: d.version, resolved: gitUrl(d) };
  const pkg = p.registry.find((r) => r.name === d.name && r.version === d.version);
  if (pkg === undefined) throw new Error(`scenario registry lacks ${d.name}@${d.version}`);
  const { tarball, integrity } = p.dist(d.name, d.version);
  const e: Record<string, unknown> = { version: d.version, resolved: tarball, integrity };
  if (hasInstall(pkg.scripts) || pkg.gypfile === true) e['hasInstallScript'] = true;
  return e;
}

/**
 * Pin file approving each `name@version` as it is in `files` (a project whose `resolved` URLs point
 * at a live registry): registry entries by fingerprint, git entries by commit.
 */
export async function pinFileFor(files: Files, specs: string[], client: RegistryClient): Promise<string> {
  const pkgs = npmAdapter.parse(files['package-lock.json']!, 'package-lock.json');
  let pins = emptyPins();
  for (const s of specs) {
    const at = s.lastIndexOf('@');
    const pkg = pkgs.find((p) => p.name === s.slice(0, at) && p.version === s.slice(at + 1));
    if (pkg === undefined) throw new Error(`cannot pin ${s}: not in the lockfile`);
    const a: Analyzed = pkg.source === 'registry' ? await analyzePackage(pkg, client) : { pkg, scripted: 'unknown' };
    if (pkg.source === 'registry' && a.fp === undefined) throw new Error(`cannot pin ${s}: ${a.incomplete ?? 'not scripted'}`);
    pins = addPin(pins, a, PIN_DATE);
  }
  return serializePins(pins);
}

/** Point a committed fixture lockfile at a live registry: resolved host and (zlib-dependent) SRI. */
export function pointAtRegistry(
  lock: string,
  r: { url: string; dist(name: string, version: string): { integrity: string } },
): string {
  const doc = JSON.parse(lock) as { packages: Record<string, { resolved?: string; version?: string; integrity?: string }> };
  for (const [key, e] of Object.entries(doc.packages)) {
    if (e.resolved === undefined || !e.resolved.startsWith(FIXTURE_REGISTRY)) continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    e.resolved = r.url + e.resolved.slice(FIXTURE_REGISTRY.length);
    e.integrity = r.dist(name, e.version!).integrity;
  }
  return json(doc);
}

/** In-memory tree: `read`, `exists`, and `read.list` (directories are the prefixes of the file keys). */
export function memReader(files: Files): { read: ReadFile; exists: (rel: string) => Promise<boolean> } {
  const has = (rel: string): boolean => Object.prototype.hasOwnProperty.call(files, rel);
  const list = async (dir: string): Promise<{ name: string; kind: 'dir' | 'file' | 'other' }[] | undefined> => {
    const pre = dir === '' ? '' : `${dir}/`;
    const seen = new Map<string, 'dir' | 'file'>();
    for (const k of Object.keys(files)) {
      if (!k.startsWith(pre)) continue;
      const rest = k.slice(pre.length);
      const i = rest.indexOf('/');
      seen.set(i < 0 ? rest : rest.slice(0, i), i < 0 ? 'file' : 'dir');
    }
    return seen.size === 0 ? undefined : [...seen].map(([name, kind]) => ({ name, kind }));
  };
  return {
    read: Object.assign(async (rel: string) => (has(rel) ? files[rel] : undefined), {
      list,
      // the file's bytes are its UTF-8 encoding
      digest: async (rel: string) => {
        if (!has(rel)) return undefined;
        const bytes = Buffer.from(files[rel]!, 'utf8');
        return { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
      },
    }),
    exists: async (rel) => has(rel),
  };
}
