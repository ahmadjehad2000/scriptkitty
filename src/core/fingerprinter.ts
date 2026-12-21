/**
 * Package fingerprinter: decides which install-time code is hashed into a package's approval digest.
 *
 * Controller rulings (binding; they supersede the plan's Task 7 "Rules" where they differ):
 * - Non-registry source → `{scripted: 'unknown'}`, no network (also when `deep`).
 * - Gate (R23), `deep` false: lockfile `hasInstallScript === false` → `{scripted: false}`, no network.
 *   `'unknown'` → fetch the manifest; no install scripts in it → `{scripted: false}` (the manifest is
 *   only a hint: a tarball whose package.json disagrees slips through here; `deep` closes that gap).
 *   `true` → straight to the tarball (manifest fetched only if the lockfile lacks a URL or SRI).
 *   `deep` true: every registry package's tarball is downloaded regardless of the lockfile flag.
 * - Download: URL = `pkg.resolved` if http(s), else `manifest.dist.tarball`; integrity = lockfile SRI,
 *   else `manifest.dist.integrity` (Yarn Berry has no SRI); neither → incomplete
 *   `integrity: no integrity available`.
 * - Script text and gypfile come ONLY from the verified tarball's `package.json`. Pass 1 reads
 *   `package.json` + `binding.gyp`; no install scripts → `{scripted: false}`. Pass 2 reads
 *   `launchTargets(scripts).paths` and hashes them with `computeFingerprint`.
 * - Whole-tarball fallback (scripted true, `fallback: 'tarball'`, opaque, launched
 *   `{'<tarball>': sha256(tgz)}`, scripts = tarball package.json install scripts when parseable else
 *   `{}`) when: any TarError in either pass (R16), package.json missing/unparseable/non-object (R16),
 *   or any launched path absent from the tarball (R20). `<` cannot be a real launched path, because
 *   launchTargets treats it as a redirect (opaque).
 * - `manifestMismatch`: the manifest was fetched AND its install scripts differ (canonical JSON) from
 *   the tarball package.json's. Not set when the tarball package.json could not be parsed.
 * - RegistryError → `{scripted: pkg.hasInstallScript, incomplete: '<code>: <message>'}`.
 * - `analyzeAll` dedupes by `name@version` (the first entry wins; duplicates share one Analyzed) and
 *   runs concurrently (the client caps concurrency).
 */
import { canonicalJson } from './canonical.js';
import { computeFingerprint, extractInstallScripts } from './hash.js';
import { launchTargets } from './launch.js';
import type { Analyzed, ResolvedPackage, ScriptName } from './model.js';
import { RegistryError, type Manifest, type RegistryClient } from '../registry/client.js';
import { readTarGz, TarError } from '../registry/tar.js';

export interface AnalyzeOptions {
  /** Download every registry tarball, ignoring the lockfile/manifest script hints. */
  deep?: boolean;
}

type Scripts = Partial<Record<ScriptName, string>>;

const TARBALL_KEY = '<tarball>';
const decoder = new TextDecoder();

const isHttpUrl = (s: string | undefined): s is string => s !== undefined && /^https?:\/\//i.test(s);
const nonEmpty = (s: string | undefined): string | undefined => (s === undefined || s === '' ? undefined : s);
const hasScripts = (s: Scripts): boolean => Object.keys(s).length > 0;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Install scripts from the tarball's package.json bytes, or a reason they cannot be read. */
function tarballScripts(raw: Uint8Array | undefined, hasBindingGyp: boolean): { scripts: Scripts } | { reason: string } {
  if (raw === undefined) return { reason: 'package.json missing from tarball' };
  let j: unknown;
  try {
    j = JSON.parse(decoder.decode(raw));
  } catch {
    return { reason: 'package.json is not valid JSON' };
  }
  if (!isRecord(j)) return { reason: 'package.json is not an object' };
  // extractInstallScripts ignores non-string script values; gypfile counts only when literally true.
  const manifestLike: { scripts?: Record<string, string>; gypfile?: boolean } = {};
  if (isRecord(j['scripts'])) manifestLike.scripts = j['scripts'] as Record<string, string>;
  if (j['gypfile'] === true) manifestLike.gypfile = true;
  return { scripts: extractInstallScripts(manifestLike, hasBindingGyp) };
}

function fallback(pkg: ResolvedPackage, tgz: Uint8Array, scripts: Scripts, reason: string, mismatch: boolean): Analyzed {
  return {
    pkg,
    scripted: true,
    fp: computeFingerprint(scripts, { [TARBALL_KEY]: tgz }, true),
    fallback: 'tarball',
    fallbackReason: reason,
    ...(mismatch ? { manifestMismatch: true } : {}),
  };
}

const tarReason = (e: TarError): string => `tar: ${e.message}`;

/** Fingerprint a verified tarball. `manifest` is set only when it was fetched (for the mismatch flag). */
function fingerprintTarball(pkg: ResolvedPackage, tgz: Uint8Array, manifest: Manifest | undefined): Analyzed {
  let pass1: Map<string, Uint8Array>;
  try {
    pass1 = readTarGz(tgz, new Set(['package.json', 'binding.gyp']));
  } catch (e) {
    if (e instanceof TarError) return fallback(pkg, tgz, {}, tarReason(e), false);
    throw e;
  }
  const parsed = tarballScripts(pass1.get('package.json'), pass1.has('binding.gyp'));
  if ('reason' in parsed) return fallback(pkg, tgz, {}, parsed.reason, false);
  const { scripts } = parsed;
  const mismatch = manifest !== undefined && canonicalJson(extractInstallScripts(manifest)) !== canonicalJson(scripts);
  if (!hasScripts(scripts)) return { pkg, scripted: false, ...(mismatch ? { manifestMismatch: true } : {}) };

  const targets = launchTargets(scripts);
  let files = new Map<string, Uint8Array>();
  if (targets.paths.length > 0) {
    try {
      files = readTarGz(tgz, new Set(targets.paths));
    } catch (e) {
      if (e instanceof TarError) return fallback(pkg, tgz, scripts, tarReason(e), mismatch);
      throw e;
    }
  }
  const absent = targets.paths.filter((p) => !files.has(p));
  if (absent.length > 0) return fallback(pkg, tgz, scripts, `launched file not in tarball: ${absent.join(', ')}`, mismatch);

  // fromEntries defines own properties, so a launched path like `__proto__` is hashed, not swallowed.
  const launched = Object.fromEntries(targets.paths.map((p) => [p, files.get(p)!]));
  return {
    pkg,
    scripted: true,
    fp: computeFingerprint(scripts, launched, targets.opaque),
    ...(mismatch ? { manifestMismatch: true } : {}),
  };
}

export async function analyzePackage(pkg: ResolvedPackage, client: RegistryClient, opts: AnalyzeOptions = {}): Promise<Analyzed> {
  if (pkg.source !== 'registry') return { pkg, scripted: 'unknown' };
  const deep = opts.deep === true;
  if (!deep && pkg.hasInstallScript === false) return { pkg, scripted: false };
  try {
    const lockUrl = isHttpUrl(pkg.resolved) ? pkg.resolved : undefined;
    const lockIntegrity = nonEmpty(pkg.integrity);
    let manifest: Manifest | undefined;
    if (!deep && pkg.hasInstallScript === 'unknown') {
      manifest = await client.manifest(pkg.name, pkg.version);
      if (!hasScripts(extractInstallScripts(manifest))) return { pkg, scripted: false };
    } else if (lockUrl === undefined || lockIntegrity === undefined) {
      manifest = await client.manifest(pkg.name, pkg.version);
    }
    const integrity = lockIntegrity ?? nonEmpty(manifest?.dist?.integrity);
    if (integrity === undefined) throw new RegistryError('integrity', 'no integrity available');
    const url = lockUrl ?? manifest?.dist?.tarball;
    if (url === undefined) throw new RegistryError('not-found', `no tarball URL for ${pkg.name}@${pkg.version}`);
    const tgz = await client.tarball(pkg.name, url, integrity);
    return fingerprintTarball(pkg, tgz, manifest);
  } catch (e) {
    if (e instanceof RegistryError) return { pkg, scripted: pkg.hasInstallScript, incomplete: `${e.code}: ${e.message}` };
    throw e;
  }
}

/** Analyze the packages that pass `filter`, keyed and deduped by `name@version` (first entry wins). */
export async function analyzeAll(
  pkgs: readonly ResolvedPackage[],
  client: RegistryClient,
  filter: (p: ResolvedPackage) => boolean,
  opts: AnalyzeOptions = {},
): Promise<Map<string, Analyzed>> {
  const jobs = new Map<string, Promise<Analyzed>>();
  for (const p of pkgs) {
    if (!filter(p)) continue;
    const key = `${p.name}@${p.version}`;
    if (!jobs.has(key)) jobs.set(key, analyzePackage(p, client, opts));
  }
  const keys = [...jobs.keys()];
  const results = await Promise.all(jobs.values());
  return new Map(keys.map((k, i) => [k, results[i]!]));
}
