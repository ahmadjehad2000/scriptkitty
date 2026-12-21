/**
 * Package fingerprinter: decides which install-time code is hashed into a package's approval digest.
 *
 * Controller rulings (binding; they supersede the plan's Task 7 "Rules" where they differ):
 * - Non-registry source → `{scripted: 'unknown'}`, no network (also when `deep`).
 * - Gate (R23), `deep` false: lockfile `hasInstallScript === false` → `{scripted: false}`, no network.
 *   `'unknown'` → fetch the manifest; download if it has install scripts, `gypfile: true` (R28) or
 *   `hasInstallScript: true` (R76: the registry's flag, which Deno counts even without a scripts map),
 *   else `{scripted: false}`. Lockfile hasInstallScript:false and script-less manifests are trusted
 *   unless --deep; npm runs node-gyp for an on-disk binding.gyp regardless (the manifest is only a
 *   hint: a tarball whose package.json disagrees slips through here; `deep` closes that gap).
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
 * - R26/R27: when the fingerprint is opaque, or the scripts invoke node-gyp (a launched
 *   `binding.gyp`: implicit or explicit `node-gyp rebuild`, `node-gyp-build`), `'<tarball>'` is also
 *   hashed: we cannot tell what an opaque script runs, and C/C++ sources and gyp includes or
 *   `<!(...)` commands are install-time code. Such packages are pinned to the exact tarball.
 * - `manifestMismatch`: the manifest was fetched AND its install scripts differ (EOL-normalised,
 *   canonical JSON) from the tarball package.json's. Not set when that package.json was unparseable.
 * - RegistryError → `{scripted: pkg.hasInstallScript, incomplete: '<code>: <message>'}`.
 * - R25: `analyzeAll` returns one Analyzed per entry passing `filter`, in input order, each with its
 *   own `pkg` (lockfile/line attribution per entry). Work is shared only between entries with the same
 *   identity `${source}|${name}@${version}|${integrity ?? resolved ?? ''}`, plus `hasInstallScript`
 *   (it drives the gate); runs concurrently (the client caps concurrency).
 */
import { canonicalJson, normalizeEol } from './canonical.js';
import { computeFingerprint, extractInstallScripts } from './hash.js';
import { launchTargets } from './launch.js';
import type { Analyzed, ResolvedPackage, ScriptName } from './model.js';
import { RegistryError, type Manifest, type RegistryClient } from '../registry/client.js';
import { hasSri } from '../registry/integrity.js';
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
const scriptsKey = (s: Scripts): string =>
  canonicalJson(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, normalizeEol(v)])));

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
  const mismatch = manifest !== undefined && scriptsKey(extractInstallScripts(manifest)) !== scriptsKey(scripts);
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
  const launched: Record<string, Uint8Array> = Object.fromEntries(targets.paths.map((p) => [p, files.get(p)!]));
  // R26/R27: opaque scripts and node-gyp builds can run anything in the tarball → pin all of it.
  if (targets.opaque || targets.paths.includes('binding.gyp')) {
    launched[TARBALL_KEY] = tgz;
  }
  return {
    pkg,
    scripted: true,
    fp: computeFingerprint(scripts, launched, targets.opaque),
    ...(mismatch ? { manifestMismatch: true } : {}),
  };
}

/** algorithm -> digest for an SRI string; undefined when any algorithm has more than one value (or a malformed token). */
function sriMap(sri: string): Map<string, string> | undefined {
  const out = new Map<string, string>();
  for (const t of sri.split(/\s+/).filter((x) => x !== '')) {
    const dash = t.indexOf('-');
    if (dash < 1) return undefined;
    const algo = t.slice(0, dash).toLowerCase();
    const digest = t.slice(dash + 1).split('?')[0]!;
    if (digest === '' || out.has(algo)) return undefined;
    out.set(algo, digest);
  }
  return out.size === 0 ? undefined : out;
}

/**
 * R46/R47: every algorithm in the lockfile SRI is also in the manifest's, with an equal digest. C1 (R104): either
 * side carrying two distinct digests for one algorithm is no SRI (hasSri), so it vouches for nothing.
 */
function integritiesAgree(lock: string, manifest: string): boolean {
  if (!hasSri(lock) || !hasSri(manifest)) return false;
  const l = sriMap(lock);
  const m = sriMap(manifest);
  if (l === undefined || m === undefined) return false;
  for (const [algo, digest] of l) {
    if (m.get(algo) !== digest) return false;
  }
  return true;
}

function urlPath(u: string | undefined): string | undefined {
  if (u === undefined) return undefined;
  try {
    return new URL(u).pathname;
  } catch {
    return undefined;
  }
}

export async function analyzePackage(pkg: ResolvedPackage, client: RegistryClient, opts: AnalyzeOptions = {}): Promise<Analyzed> {
  if (pkg.source !== 'registry') return { pkg, scripted: 'unknown' };
  const deep = opts.deep === true;
  if (!deep && pkg.hasInstallScript === false) return { pkg, scripted: false };
  try {
    const lockUrl = isHttpUrl(pkg.resolved) ? pkg.resolved : undefined;
    const lockIntegrity = nonEmpty(pkg.integrity);
    let manifest: Manifest | undefined;
    let forcedMismatch = false;
    if (!deep && pkg.hasInstallScript === 'unknown') {
      manifest = await client.manifest(pkg.name, pkg.version);
      // R44: the manifest describes name@version on the registry; it speaks for the locked tarball only if
      // that tarball is the one the manifest advertises. Otherwise the gate is untrusted: fingerprint the locked tarball.
      // R46: trust the manifest only when it provably describes the locked tarball. A lockfile entry with neither
      // URL nor integrity is fetched by name@version from the registry the manifest came from, so it is trusted.
      const mi = nonEmpty(manifest.dist?.integrity);
      if (lockUrl === undefined && lockIntegrity === undefined) forcedMismatch = false;
      else {
        const mp = urlPath(manifest.dist?.tarball);
        const lp = urlPath(lockUrl);
        const integrityOk = lockIntegrity !== undefined && mi !== undefined && integritiesAgree(lockIntegrity, mi);
        const urlOk = lockUrl === undefined || (lp !== undefined && mp !== undefined && lp === mp);
        forcedMismatch = !(integrityOk && urlOk);
      }
      // R28/R76: a gypfile or the registry's hasInstallScript flag (Deno runs scripts on it) also opens the gate
      if (!forcedMismatch && !hasScripts(extractInstallScripts(manifest)) && manifest.gypfile !== true && manifest.hasInstallScript !== true) {
        return { pkg, scripted: false };
      }
    } else if (lockUrl === undefined || lockIntegrity === undefined) {
      manifest = await client.manifest(pkg.name, pkg.version);
    }
    const integrity = lockIntegrity ?? nonEmpty(manifest?.dist?.integrity);
    if (integrity === undefined) throw new RegistryError('integrity', 'no integrity available');
    const url = lockUrl ?? manifest?.dist?.tarball;
    if (url === undefined) throw new RegistryError('not-found', `no tarball URL for ${pkg.name}@${pkg.version}`);
    const tgz = await client.tarball(pkg.name, url, integrity);
    const a = fingerprintTarball(pkg, tgz, manifest);
    return forcedMismatch ? { ...a, manifestMismatch: true } : a;
  } catch (e) {
    if (e instanceof RegistryError) return { pkg, scripted: pkg.hasInstallScript, incomplete: `${e.code}: ${e.message}` };
    throw e;
  }
}

/**
 * Analyze the packages that pass `filter`: one result per kept entry, in input order, each carrying
 * its own `pkg`. Entries with the same source, name@version, integrity (or URL) and hasInstallScript
 * share one analysis.
 */
export async function analyzeAll(
  pkgs: readonly ResolvedPackage[],
  client: RegistryClient,
  filter: (p: ResolvedPackage) => boolean,
  opts: AnalyzeOptions = {},
): Promise<Analyzed[]> {
  const jobs = new Map<string, Promise<Analyzed>>();
  const kept = pkgs.filter(filter);
  const work = kept.map((p) => {
    // hasInstallScript is part of the key: it drives the gate, so a `false` entry must not answer for a `true` one.
    const key = `${p.source}|${p.name}@${p.version}|${nonEmpty(p.integrity) ?? nonEmpty(p.resolved) ?? ''}|${String(p.hasInstallScript)}`;
    let job = jobs.get(key);
    if (job === undefined) {
      job = analyzePackage(p, client, opts);
      jobs.set(key, job);
    }
    return job;
  });
  const results = await Promise.all(work);
  return results.map((a, i) => (a.pkg === kept[i] ? a : { ...a, pkg: kept[i]! }));
}
