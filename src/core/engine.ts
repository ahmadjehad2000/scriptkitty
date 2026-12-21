/**
 * The check/init engine: lockfiles → packages → fingerprints → findings.
 *
 * - Head: every detected lockfile (or only `lockfile`), packages concatenated, each keeping its own
 *   `lockfile`. Approvals come from the head's PM config, pins from the head `scriptkitty.lock.json`.
 * - Analysed on head: registry packages the lockfile does not mark script-free (all with `deep`),
 *   and every git/tarball/file package (link and workspace entries are the project itself).
 * - Base (when given): the same lockfile paths are read at the base; a missing one means an empty
 *   base (everything is new), never "no base". The base lockfile is read even when no base package
 *   needs analysis, so an unreachable base ref always fails. Base packages are analysed only for
 *   names whose head entry was fingerprinted and has no registry pin: the PM-approved comparison and
 *   the NEW_SCRIPTED / PENDING / R31 decisions need base digests, pinned names never do.
 */
import { readApprovals } from '../approvals/index.js';
import { detectLockfiles } from '../lockfiles/detect.js';
import { LockfileError, type LockfileAdapter } from '../lockfiles/types.js';
import type { RegistryClient } from '../registry/client.js';
import type { ReadFile } from '../util/fsread.js';
import { quoteClip } from '../util/lines.js';
import { VERSION } from '../version.js';
import { diff } from './diff.js';
import { analyzeAll } from './fingerprinter.js';
import { UsageError, type Analyzed, type FindingKind, type PmApproval, type Report, type ResolvedPackage } from './model.js';
import { addPin, emptyPins, isDigestPinned, isSourcePinned, parsePins, PIN_FILENAME, type PinFile } from './pins.js';

export type Exists = (relPath: string) => Promise<boolean>;

export interface CheckOptions {
  head: ReadFile;
  headExists: Exists;
  base?: ReadFile;
  /**
   * Accepted for symmetry with `headExists`. Base lockfiles are read at the paths detected on head,
   * so detection (the only user of `exists`) never runs on the base.
   */
  baseExists?: Exists;
  client: RegistryClient;
  /** Analyse only this detected lockfile. */
  lockfile?: string;
  /** Download every registry tarball, ignoring lockfile and manifest script hints. */
  deep?: boolean;
}

export interface InitOptions {
  head: ReadFile;
  headExists: Exists;
  client: RegistryClient;
  now: Date;
  deep?: boolean;
}

interface HeadState {
  lockfiles: { path: string; adapter: LockfileAdapter }[];
  pkgs: ResolvedPackage[];
  approvals: PmApproval[];
  pins: PinFile;
  analyzed: Analyzed[];
}

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

const analyzable =
  (deep: boolean) =>
  (p: ResolvedPackage): boolean =>
    p.source === 'registry' ? deep || p.hasInstallScript !== false : p.source !== 'link' && p.source !== 'workspace';

async function loadHead(o: {
  head: ReadFile;
  headExists: Exists;
  client: RegistryClient;
  lockfile?: string;
  deep?: boolean;
}): Promise<HeadState> {
  let found = await detectLockfiles(o.head, o.headExists);
  if (o.lockfile !== undefined) {
    const want = o.lockfile;
    const all = found.map((l) => l.path);
    found = found.filter((l) => l.path === want);
    if (found.length === 0) {
      throw new UsageError(`lockfile ${quoteClip(want)} not found; detected: ${all.map((p) => quoteClip(p)).join(', ')}`);
    }
  }
  const pkgs = found.flatMap((l) => l.adapter.parse(l.content, l.path));
  const approvals = await readApprovals([...new Set(found.map((l) => l.adapter.pm))], o.head);
  const pinText = await o.head(PIN_FILENAME);
  const pins = pinText === undefined ? emptyPins() : parsePins(pinText);
  const deep = o.deep === true;
  const analyzed = await analyzeAll(pkgs, o.client, analyzable(deep), { deep });
  return { lockfiles: found.map(({ path, adapter }) => ({ path, adapter })), pkgs, approvals, pins, analyzed };
}

async function loadBase(o: CheckOptions, base: ReadFile, h: HeadState): Promise<Analyzed[]> {
  const pkgs: ResolvedPackage[] = [];
  for (const l of h.lockfiles) {
    const text = await base(l.path);
    if (text === undefined) continue;
    try {
      pkgs.push(...l.adapter.parse(text, l.path));
    } catch (e) {
      if (e instanceof LockfileError) throw new LockfileError(`base ref: ${e.message}`);
      throw e;
    }
  }
  const need = new Set(
    h.analyzed
      .filter((a) => a.pkg.source === 'registry' && a.fp !== undefined && !has(h.pins.registry, a.pkg.name))
      .map((a) => a.pkg.name),
  );
  if (need.size === 0) return [];
  const deep = o.deep === true;
  return analyzeAll(pkgs, o.client, (p) => p.source === 'registry' && need.has(p.name), { deep });
}

const uniqueIds = (pkgs: ResolvedPackage[]): number => new Set(pkgs.map((p) => `${p.name}@${p.version}`)).size;

export async function runCheck(o: CheckOptions): Promise<Report> {
  const h = await loadHead(o);
  const base = o.base === undefined ? undefined : await loadBase(o, o.base, h);
  const findings = diff({ head: h.analyzed, ...(base !== undefined ? { base } : {}), pins: h.pins, pmApprovals: h.approvals });
  const count = (k: FindingKind): number => findings.filter((f) => f.kind === k).length;
  return {
    schemaVersion: 1,
    tool: { name: 'scriptkitty', version: VERSION },
    lockfiles: h.lockfiles.map((l) => ({ path: l.path, pm: l.adapter.pm })),
    summary: {
      // link entries point at another entry of the lockfile; they are not dependencies themselves.
      deps: uniqueIds(h.pkgs.filter((p) => p.source !== 'link')),
      scripted: uniqueIds(h.analyzed.filter((a) => a.scripted === true).map((a) => a.pkg)),
      changed: count('CHANGED_APPROVED'),
      new: count('NEW_SCRIPTED'),
      unverifiable: count('UNVERIFIABLE'),
      pending: count('PENDING'),
      incomplete: count('INCOMPLETE'),
    },
    findings,
  };
}

/**
 * Bootstrap pins from the package manager's own approvals, keeping existing pins. Each scripted
 * PM-approved registry entry is pinned by digest, each PM-approved git/tarball/file entry by
 * commit or integrity (an existing source pin for that name is never replaced). Everything else
 * that may run install-time code and is not already pinned is returned as pending, including
 * entries that cannot be pinned (mutable git ref, incomplete analysis); one such entry never aborts.
 */
export async function runInit(o: InitOptions): Promise<{ pins: PinFile; pending: Analyzed[] }> {
  const h = await loadHead(o);
  const approved = new Set(h.approvals.map((a) => a.name));
  let pins = h.pins;
  const pending: Analyzed[] = [];
  for (const a of h.analyzed) {
    const { pkg } = a;
    let pinnable: boolean;
    if (pkg.source === 'registry') {
      if (a.fp === undefined && a.scripted === false && a.incomplete === undefined) continue;
      if (a.fp !== undefined && isDigestPinned(pins, pkg.name, a.fp.digest)) continue;
      pinnable = a.fp !== undefined;
    } else {
      if (isSourcePinned(pins, pkg)) continue;
      pinnable = !has(pins.sources, pkg.name);
    }
    if (pinnable && approved.has(pkg.name)) {
      try {
        pins = addPin(pins, a, o.now);
        continue;
      } catch (e) {
        if (!(e instanceof UsageError)) throw e;
      }
    }
    pending.push(a);
  }
  return { pins, pending };
}
