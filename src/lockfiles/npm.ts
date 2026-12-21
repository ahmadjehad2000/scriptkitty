import type { ResolvedPackage, Source } from '../core/model.js';
import { lineOf, quoteClip } from '../util/lines.js';
import { LockfileError, type LockfileAdapter } from './types.js';

const NM = 'node_modules/';
const GIT_PREFIXES = ['git+', 'git:', 'github:', 'gitlab:', 'bitbucket:'];

function nameFromKey(key: string): string {
  const i = key.lastIndexOf(NM);
  return i >= 0 ? key.slice(i + NM.length) : key.slice(key.lastIndexOf('/') + 1);
}

function classify(resolved: string): { source: Source; commit?: string } {
  if (GIT_PREFIXES.some((p) => resolved.startsWith(p))) {
    const h = resolved.lastIndexOf('#');
    const c = h >= 0 ? resolved.slice(h + 1) : '';
    return /^[0-9a-f]{40}$/i.test(c) ? { source: 'git', commit: c.toLowerCase() } : { source: 'git' };
  }
  if (resolved.startsWith('file:')) return { source: 'file' };
  if (/^https?:\/\//i.test(resolved)) {
    let p = resolved;
    const cut = p.search(/[?#]/);
    if (cut >= 0) p = p.slice(0, cut);
    return { source: p.includes('/-/') && p.endsWith('.tgz') ? 'registry' : 'tarball' };
  }
  return { source: 'tarball' };
}

export const npmAdapter: LockfileAdapter = {
  pm: 'npm',
  filenames: ['package-lock.json', 'npm-shrinkwrap.json'],
  parse(content, lockfilePath) {
    let doc: unknown;
    try {
      doc = JSON.parse(content);
    } catch {
      throw new LockfileError(`${lockfilePath}: invalid JSON`);
    }
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
      throw new LockfileError(`${lockfilePath}: not a lockfile object`);
    }
    const d = doc as { lockfileVersion?: unknown; packages?: unknown };
    if (d.lockfileVersion === 1 || d.packages === undefined) {
      throw new LockfileError(`${lockfilePath}: lockfileVersion 1 is not supported; regenerate with npm >=7`);
    }
    if (typeof d.packages !== 'object' || d.packages === null || Array.isArray(d.packages)) {
      throw new LockfileError(`${lockfilePath}: "packages" is not an object`);
    }
    const out: ResolvedPackage[] = [];
    for (const [key, raw] of Object.entries(d.packages as Record<string, unknown>)) {
      if (key === '') continue;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new LockfileError(`${lockfilePath}: malformed entry ${quoteClip(key)}`);
      }
      const e = raw as Record<string, unknown>;
      const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
      const isLink = e.link === true;
      const version = str(e.version);
      if (!isLink && version === undefined) {
        throw new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} has no version`);
      }
      const name = str(e.name) ?? nameFromKey(key);
      const resolved = str(e.resolved);
      const integrity = str(e.integrity);
      let source: Source;
      let commit: string | undefined;
      let keepResolved = resolved;
      if (isLink) source = 'link';
      else if (!key.includes(NM)) source = 'workspace';
      else if (resolved === undefined || e.inBundle === true) {
        // Bundled or resolved-less registry entries: npm still runs their install scripts.
        source = 'registry';
        keepResolved = e.inBundle === true ? undefined : resolved;
        if (resolved !== undefined) ({ source, commit } = classify(resolved));
        if (e.inBundle === true) source = 'registry';
      } else ({ source, commit } = classify(resolved));
      const pkg: ResolvedPackage = {
        name,
        version: version ?? '',
        source,
        hasInstallScript: e.hasInstallScript === true,
        lockfile: lockfilePath,
      };
      if (keepResolved !== undefined) pkg.resolved = keepResolved;
      if (integrity !== undefined) pkg.integrity = integrity;
      if (commit !== undefined) pkg.commit = commit;
      const line = lineOf(content, JSON.stringify(key));
      if (line !== undefined) pkg.line = line;
      out.push(pkg);
    }
    return out;
  },
};
