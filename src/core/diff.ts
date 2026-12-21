import { SEVERITY, type Analyzed, type Finding, type FindingKind, type PmApproval, type PmId } from './model.js';
import { isDigestPinned, isSourcePinned, type PinEntry, type PinFile } from './pins.js';
import { quoteClip } from '../util/lines.js';

export interface DiffInput {
  head: Analyzed[];
  base?: Analyzed[];
  pins: PinFile;
  pmApprovals: PmApproval[];
  /**
   * I2 (R104): the package manager of each lockfile path. An approval counts for an entry only when its PM is the
   * entry's lockfile's: one PM's allowlist never approves another's install. A lockfile missing here approves nothing.
   */
  lockfilePms: Readonly<Record<string, PmId>>;
}

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const RANK = { high: 0, warn: 1, info: 2 } as const;
const short = (d: string): string => d.slice(0, 12);
const clip = (s: string): string => (s.length > 80 ? `${s.slice(0, 80)}...` : s);

function suffix(a: Analyzed): string {
  let s = '';
  if (a.fp?.opaque) s += ' · launched files unknown';
  if (a.fallback) s += ` · whole-tarball pin (${a.fallbackReason ?? 'unknown reason'})`;
  if (a.manifestMismatch) s += ' · registry manifest disagrees with tarball';
  // a registry entry the engine kept as one but noted (since R107 an npm lockfile URL on another host is a tarball)
  if (a.pkg.source === 'registry' && a.pkg.registryNote !== undefined) s += ` · ${clip(a.pkg.registryNote)}`;
  return s;
}

/** R51: the engine turned the entry into a `file` one because these directories hold a package.json. */
function shadowNote(a: Analyzed): string {
  const dirs = a.pkg.source === 'file' ? (a.pkg.localShadow ?? []) : [];
  if (dirs.length === 0) return '';
  return `; local ${dirs.length === 1 ? 'directory' : 'directories'} ${dirs.map((d) => quoteClip(d)).join(', ')} shadows the lockfile entry`;
}

const isScripted = (a: Analyzed): boolean => a.scripted === true || a.fp !== undefined;

function newestPin(entries: PinEntry[]): PinEntry {
  return entries.reduce((n, e) => (cmp(e.approvedAt, n.approvedAt) > 0 ? e : n));
}

export function diff(input: DiffInput): Finding[] {
  const { head, base, pins, pmApprovals, lockfilePms } = input;
  const approvedByPm = new Map<string, string>();
  for (const a of pmApprovals) {
    const k = JSON.stringify([a.pm, a.name]);
    if (!approvedByPm.has(k)) approvedByPm.set(k, a.via);
  }
  const approvalOf = (a: Analyzed): string | undefined => {
    const pm = has(lockfilePms, a.pkg.lockfile) ? lockfilePms[a.pkg.lockfile] : undefined;
    return pm === undefined ? undefined : approvedByPm.get(JSON.stringify([pm, a.pkg.name]));
  };

  const baseByName = new Map<string, Analyzed[]>();
  for (const b of base ?? []) {
    const l = baseByName.get(b.pkg.name);
    if (l) l.push(b);
    else baseByName.set(b.pkg.name, [b]);
  }

  const out = new Map<string, Finding>();
  const add = (a: Analyzed, kind: FindingKind, detail: string, fromVersion?: string): void => {
    const f: Finding = { kind, severity: SEVERITY[kind], name: a.pkg.name, detail };
    f.version = a.pkg.version;
    if (fromVersion !== undefined) f.fromVersion = fromVersion;
    f.lockfile = a.pkg.lockfile;
    if (a.pkg.line !== undefined) f.line = a.pkg.line;
    if (a.fp) {
      f.digest = a.fp.digest;
      if (a.fp.opaque) f.opaque = true;
    }
    const k = JSON.stringify([kind, f.name, f.version, f.digest ?? null, f.lockfile]);
    if (!out.has(k)) out.set(k, f);
  };

  for (const a of head) {
    const { pkg } = a;
    if (pkg.source === 'link' || pkg.source === 'workspace') continue;
    if (a.incomplete !== undefined) {
      add(a, 'INCOMPLETE', a.incomplete);
      continue;
    }
    if (pkg.source !== 'registry') {
      if (!isSourcePinned(pins, pkg)) {
        const why = pkg.unpinnable !== undefined ? 'cannot be pinned' : has(pins.sources, pkg.name) ? 'pinned ref differs' : 'not pinned';
        const reg = pkg.registryNote === undefined ? '' : `; ${pkg.registryNote}`;
        add(a, 'UNVERIFIABLE', `${pkg.source} dependency: ${why}${shadowNote(a)}${reg}`);
      }
      continue;
    }
    if (a.scripted === false && !a.fp) continue;
    if (!a.fp) {
      add(a, 'INCOMPLETE', a.scripted === 'unknown' ? 'could not determine install scripts' : 'no fingerprint');
      continue;
    }
    const digest = a.fp.digest;
    const sfx = suffix(a);
    const pinned = has(pins.registry, pkg.name) ? pins.registry[pkg.name]! : undefined;
    const baseEntries = baseByName.get(pkg.name) ?? [];

    if (pinned) {
      if (isDigestPinned(pins, pkg.name, digest)) continue;
      const newest = newestPin(pinned);
      add(
        a,
        'CHANGED_APPROVED',
        `digest ${short(digest)} not in approved set (${pinned.length} approved)${sfx}`,
        newest.firstVersion,
      );
      continue;
    }

    const via = approvalOf(a);
    if (via !== undefined) {
      const scriptedBase = baseEntries.filter(isScripted);
      if (base === undefined) {
        add(a, 'PM_APPROVED_UNPINNED', `approved via ${clip(via)}; no scriptkitty pin`);
        continue;
      }
      if (baseEntries.length === 0) {
        // I2 (R104): an allowlist entry approves a name, not code; a dependency the base did not have is new
        // install-time code, whatever the allowlist said ahead of time
        add(a, 'NEW_SCRIPTED', `approved by name; not in base (via ${clip(via)})${sfx}`);
        continue;
      }
      if (baseEntries.some((b) => b.fp?.digest === digest)) {
        add(a, 'PM_APPROVED_UNPINNED', `approved via ${clip(via)}; no scriptkitty pin`);
        continue;
      }
      const versions = [...new Set(baseEntries.map((b) => b.pkg.version))];
      const why =
        scriptedBase.length === 0
          ? 'base had no install scripts'
          : `digest ${short(digest)} differs from base`;
      add(a, 'CHANGED_APPROVED', `approved via ${clip(via)}; ${why}${sfx}`, versions.length === 1 ? versions[0] : undefined);
      continue;
    }

    const scriptedBase = baseEntries.filter(isScripted);
    if (base !== undefined && scriptedBase.length === 0) {
      add(a, 'NEW_SCRIPTED', `new install scripts, not approved${sfx}`);
    } else if (base !== undefined && !scriptedBase.some((b) => b.fp?.digest === digest)) {
      add(a, 'NEW_SCRIPTED', `install code changed since base (not approved)${sfx}`);
    } else {
      add(a, 'PENDING', `install scripts not approved${sfx}`);
    }
  }

  const headNames = new Set(head.map((a) => a.pkg.name));
  const pinNames = new Set([...Object.keys(pins.registry), ...Object.keys(pins.sources)]);
  for (const name of pinNames) {
    if (headNames.has(name)) continue;
    out.set(JSON.stringify(['STALE_PIN', name]), {
      kind: 'STALE_PIN',
      severity: SEVERITY.STALE_PIN,
      name,
      detail: 'pinned but not present in the lockfile',
    });
  }

  return [...out.values()].sort(
    (x, y) =>
      RANK[x.severity] - RANK[y.severity] ||
      cmp(x.name, y.name) ||
      cmp(x.version ?? '', y.version ?? '') ||
      cmp(x.lockfile ?? '', y.lockfile ?? ''),
  );
}
