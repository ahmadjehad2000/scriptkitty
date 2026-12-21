/**
 * The check/init engine: lockfiles → packages → fingerprints → findings.
 *
 * - Head: every detected lockfile (or only `lockfile`), packages concatenated, each keeping its own
 *   `lockfile`. Pins come from the head `scriptkitty.lock.json`.
 * - Approvals (R36): with a base, only PM approvals present on both base and head (name + PM)
 *   count, so a PR cannot approve its own install script; without a base, the head's.
 * - Analysed on head (R37): every entry except link/workspace (the project itself); pinned and
 *   approved names always with deep semantics.
 * - Base (R39, when given): lockfiles detected on the base itself and pooled; none at all means an
 *   empty base (everything is new), never "no base". The base is always read, so an unreachable
 *   base ref always fails. Base packages are analysed only for names whose head entry was
 *   fingerprinted and has no registry pin: the PM-approved comparison and the NEW_SCRIPTED /
 *   PENDING / R31 decisions need base digests, pinned names never do.
 */
import { readApprovals } from '../approvals/index.js';
import { detectLockfiles } from '../lockfiles/detect.js';
import { LockfileError, NoLockfileError, type LockfileAdapter } from '../lockfiles/types.js';
import type { RegistryClient } from '../registry/client.js';
import type { ReadFile } from '../util/fsread.js';
import { quoteClip } from '../util/lines.js';
import { VERSION } from '../version.js';
import { diff } from './diff.js';
import { analyzeAll } from './fingerprinter.js';
import {
  UsageError,
  type Analyzed,
  type FindingKind,
  type PmApproval,
  type PmId,
  type Report,
  type ResolvedPackage,
} from './model.js';
import { addPin, emptyPins, isDigestPinned, isSourcePinned, parsePins, PIN_FILENAME, type PinFile } from './pins.js';

export type Exists = (relPath: string) => Promise<boolean>;

export interface CheckOptions {
  head: ReadFile;
  headExists: Exists;
  base?: ReadFile;
  /** Lockfile detection on the base; defaults to "`base` can read it". */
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
}

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

async function loadHead(o: { head: ReadFile; headExists: Exists; lockfile?: string }): Promise<HeadState> {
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
  const approvals = await readApprovals(pmsOf(found), o.head);
  const pinText = await o.head(PIN_FILENAME);
  const pins = pinText === undefined ? emptyPins() : parsePins(pinText);
  return { lockfiles: found.map(({ path, adapter }) => ({ path, adapter })), pkgs, approvals, pins };
}

const pmsOf = (ls: { adapter: LockfileAdapter }[]): PmId[] => [...new Set(ls.map((l) => l.adapter.pm))];

const baseLockfileError = (e: unknown): unknown => (e instanceof LockfileError ? new LockfileError(`base ref: ${e.message}`) : e);

/**
 * R39: base lockfiles are detected on the base itself (each parsed by its own adapter, all packages
 * pooled; diff matches by name), so a lockfile or PM switch does not empty the base. No lockfile at
 * all → empty base. With `lockfile`, the base's lockfile at that path is used when it has one.
 */
async function loadBase(o: CheckOptions, base: ReadFile, h: HeadState): Promise<{ pkgs: ResolvedPackage[]; approvals: PmApproval[] }> {
  const exists = o.baseExists ?? (async (rel: string) => (await base(rel)) !== undefined);
  let found: Awaited<ReturnType<typeof detectLockfiles>>;
  try {
    found = await detectLockfiles(base, exists);
  } catch (e) {
    if (!(e instanceof NoLockfileError)) throw baseLockfileError(e);
    found = [];
  }
  if (o.lockfile !== undefined && found.some((l) => l.path === o.lockfile)) found = found.filter((l) => l.path === o.lockfile);
  let pkgs: ResolvedPackage[];
  try {
    pkgs = found.flatMap((l) => l.adapter.parse(l.content, l.path));
  } catch (e) {
    throw baseLockfileError(e);
  }
  try {
    return { pkgs, approvals: await readApprovals(pmsOf(h.lockfiles), base) };
  } catch (e) {
    throw e instanceof UsageError ? new UsageError(`base ref: ${e.message}`) : e;
  }
}

/**
 * R37: every head entry except link/workspace is analysed (script-free lockfile hints cost no
 * network). Entries whose name has a registry pin or an effective PM approval are analysed with
 * deep semantics: an approved name must never escape fingerprinting because the lockfile or the
 * manifest says it has no install script. One Analyzed per kept entry, in input order.
 */
async function analyzeHead(
  pkgs: ResolvedPackage[],
  client: RegistryClient,
  deep: boolean,
  pins: PinFile,
  approvals: PmApproval[],
): Promise<Analyzed[]> {
  const approved = new Set(approvals.map((a) => a.name));
  const deepFor = (p: ResolvedPackage): boolean => deep || has(pins.registry, p.name) || approved.has(p.name);
  const kept = pkgs.filter((p) => p.source !== 'link' && p.source !== 'workspace');
  const [deepRun, plainRun] = await Promise.all([
    analyzeAll(kept, client, deepFor, { deep: true }),
    analyzeAll(kept, client, (p) => !deepFor(p), { deep: false }),
  ]);
  let d = 0;
  let n = 0;
  return kept.map((p) => (deepFor(p) ? deepRun[d++]! : plainRun[n++]!));
}

/** Base digests are needed only for names fingerprinted on head without a registry pin. */
function analyzeBase(o: CheckOptions, pkgs: ResolvedPackage[], head: Analyzed[], pins: PinFile): Promise<Analyzed[]> {
  const need = new Set(
    head.filter((a) => a.pkg.source === 'registry' && a.fp !== undefined && !has(pins.registry, a.pkg.name)).map((a) => a.pkg.name),
  );
  if (need.size === 0) return Promise.resolve([]);
  return analyzeAll(pkgs, o.client, (p) => p.source === 'registry' && need.has(p.name), { deep: o.deep === true });
}

const uniqueIds = (pkgs: ResolvedPackage[]): number => new Set(pkgs.map((p) => `${p.name}@${p.version}`)).size;

export async function runCheck(o: CheckOptions): Promise<Report> {
  const h = await loadHead(o);
  let approvals = h.approvals;
  let basePkgs: ResolvedPackage[] | undefined;
  if (o.base !== undefined) {
    const b = await loadBase(o, o.base, h);
    basePkgs = b.pkgs;
    // R36: a PR cannot approve its own install scripts; only approvals the base already had count.
    approvals = h.approvals.filter((a) => b.approvals.some((x) => x.name === a.name && x.pm === a.pm));
  }
  const analyzed = await analyzeHead(h.pkgs, o.client, o.deep === true, h.pins, approvals);
  const base = basePkgs === undefined ? undefined : await analyzeBase(o, basePkgs, analyzed, h.pins);
  const findings = diff({ head: analyzed, ...(base !== undefined ? { base } : {}), pins: h.pins, pmApprovals: approvals });
  const count = (k: FindingKind): number => findings.filter((f) => f.kind === k).length;
  return {
    schemaVersion: 1,
    tool: { name: 'scriptkitty', version: VERSION },
    lockfiles: h.lockfiles.map((l) => ({ path: l.path, pm: l.adapter.pm })),
    summary: {
      // Workspace members and the links to them are the project itself, not dependencies.
      deps: uniqueIds(h.pkgs.filter((p) => p.source !== 'link' && p.source !== 'workspace')),
      scripted: uniqueIds(analyzed.filter((a) => a.scripted === true).map((a) => a.pkg)),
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
 * commit or integrity. A name that already has a pin (registry or source) never gets another
 * digest or ref here. Everything else
 * that may run install-time code and is not already pinned is returned as pending, including
 * entries that cannot be pinned (mutable git ref, incomplete analysis); one such entry never aborts.
 */
export async function runInit(o: InitOptions): Promise<{ pins: PinFile; pending: Analyzed[] }> {
  const h = await loadHead(o);
  const analyzed = await analyzeHead(h.pkgs, o.client, o.deep === true, h.pins, h.approvals);
  const approved = new Set(h.approvals.map((a) => a.name));
  let pins = h.pins;
  const pending: Analyzed[] = [];
  for (const a of analyzed) {
    const { pkg } = a;
    let pinnable: boolean;
    if (pkg.source === 'registry') {
      if (a.fp === undefined && a.scripted === false && a.incomplete === undefined) continue;
      if (a.fp !== undefined && isDigestPinned(pins, pkg.name, a.fp.digest)) continue;
      // R38: a name the input pin file already pins gets new digests only through review, never init.
      pinnable = a.fp !== undefined && !has(h.pins.registry, pkg.name);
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
