import { isValidPackageName } from './names.js';
import { NPM_THROWS, npmHostedGit } from './npm-hosted-git.js';
import type { ResolvedPackage, Source } from '../core/model.js';
import { objectKeyLines, quoteClip } from '../util/lines.js';
import { LockfileError, type LockfileAdapter } from './types.js';

const NM = 'node_modules/';
const GIT_PREFIXES = ['git+', 'git:', 'github:', 'gitlab:', 'bitbucket:', 'gist:', 'sourcehut:'];

function nameFromKey(key: string): string {
  const i = key.lastIndexOf(NM);
  return i >= 0 ? key.slice(i + NM.length) : key.slice(key.lastIndexOf('/') + 1);
}

const HEX40 = /^[0-9a-f]{40}$/i;

const whatwgParses = (u: string): boolean => {
  try {
    new URL(u);
    return true;
  } catch {
    return false;
  }
};

/**
 * Source of a non-bundled entry from its `resolved`, as npm reads it (npm-package-arg): `file:`, then (R107) anything
 * hosted-git-info recognizes, such as `https://bitbucket.org/<u>/<p>/-/<p>-1.0.0.tgz` or github's `/tree/<ref>/…`
 * (npm installs those as git dependencies without checking the integrity; the commit is the ref npm checks out),
 * then git schemes (any case), then http(s) URLs: `registry` for the registry layout (the engine then checks the
 * host, R107), `tarball` otherwise.
 */
function classify(resolved: string): { source: Source; commit?: string } | undefined {
  if (resolved.startsWith('file:')) return { source: 'file' };
  // npm-package-arg asks hosted-git-info before it looks at the scheme
  const hosted = npmHostedGit(resolved);
  if (hosted === NPM_THROWS) return { source: 'tarball' };
  if (hosted !== undefined) return HEX40.test(hosted.committish) ? { source: 'git', commit: hosted.committish.toLowerCase() } : { source: 'git' };
  const lower = resolved.toLowerCase();
  if (GIT_PREFIXES.some((p) => lower.startsWith(p))) {
    const h = resolved.lastIndexOf('#');
    const c = h >= 0 ? resolved.slice(h + 1) : '';
    return HEX40.test(c) ? { source: 'git', commit: c.toLowerCase() } : { source: 'git' };
  }
  if (/^https?:\/\//i.test(resolved)) {
    let p = resolved;
    const cut = p.search(/[?#]/);
    if (cut >= 0) p = p.slice(0, cut);
    // R107: npm-package-arg reads a remote spec with new URL() and throws on what that refuses (npm installs nothing)
    return { source: p.includes('/-/') && p.endsWith('.tgz') && whatwgParses(resolved) ? 'registry' : 'tarball' };
  }
  return undefined;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Integrity of the nearest non-bundled ancestor entry: the tarball that actually ships a bundled dep. */
function bundleParentIntegrity(
  key: string,
  pkgs: Record<string, unknown>,
  where: string,
): string | undefined {
  let end = key.lastIndexOf('/' + NM);
  while (end > 0) {
    const anc = pkgs[key.slice(0, end)];
    if (isObj(anc) && anc.inBundle !== true) {
      return typeof anc.integrity === 'string' ? anc.integrity : undefined;
    }
    end = key.lastIndexOf('/' + NM, end - 1);
  }
  throw new LockfileError(`${where}: bundled entry ${quoteClip(key)} has no non-bundled ancestor`);
}

export const npmAdapter: LockfileAdapter = {
  pm: 'npm',
  filenames: ['package-lock.json', 'npm-shrinkwrap.json'],
  parse(content, lockfilePath) {
    let doc: unknown;
    try {
      doc = JSON.parse(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content);
    } catch {
      throw new LockfileError(`${lockfilePath}: invalid JSON`);
    }
    if (!isObj(doc)) throw new LockfileError(`${lockfilePath}: not a lockfile object`);
    const lv = doc.lockfileVersion;
    if (lv === 1) {
      throw new LockfileError(`${lockfilePath}: lockfileVersion 1 is not supported; regenerate with npm >=7`);
    }
    if (doc.packages === undefined) {
      if (typeof lv === 'number' && lv >= 2) {
        throw new LockfileError(`${lockfilePath}: lockfileVersion ${lv} has no "packages" map`);
      }
      throw new LockfileError(`${lockfilePath}: no "packages" map; regenerate with npm >=7`);
    }
    if (!isObj(doc.packages)) throw new LockfileError(`${lockfilePath}: "packages" is not an object`);
    const pkgs = doc.packages;
    let lines = new Map<string, number>();
    try {
      lines = objectKeyLines(content);
    } catch {
      // line numbers are cosmetic
    }
    const out: ResolvedPackage[] = [];
    for (const [key, raw] of Object.entries(pkgs)) {
      if (key === '') continue;
      const bad = (what: string): LockfileError =>
        new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} ${what}`);
      if (!isObj(raw)) throw bad('is malformed');
      const e = raw;
      const optStr = (f: string): string | undefined => {
        const v = e[f];
        if (v === undefined) return undefined;
        if (typeof v !== 'string') throw bad(`has invalid "${f}"`);
        return v;
      };
      const optBool = (f: string): boolean => {
        const v = e[f];
        if (v === undefined) return false;
        if (typeof v !== 'boolean') throw bad(`has invalid "${f}"`);
        return v;
      };
      const isLink = optBool('link');
      const inBundle = optBool('inBundle');
      const hasInstallScript = optBool('hasInstallScript');
      const version = optStr('version');
      const resolved = optStr('resolved');
      const integrity = optStr('integrity');
      const nameField = optStr('name');
      if (!isLink && version === undefined) throw bad('has no version');
      const name = nameField ?? nameFromKey(key);
      if (name === '') throw bad('has an empty name');

      let source: Source;
      let commit: string | undefined;
      let outResolved = resolved;
      let outIntegrity = integrity;
      if (isLink) source = 'link';
      else if (inBundle) {
        if (!hasInstallScript) continue; // ships inside its parent tarball; nothing runs
        source = 'tarball';
        outResolved = undefined;
        outIntegrity = bundleParentIntegrity(key, pkgs, lockfilePath);
      } else {
        const c = resolved === undefined ? undefined : classify(resolved);
        if (!key.includes(NM)) {
          // Workspace member; a remote resolved still wins (fail safe).
          if (c && c.source !== 'file') ({ source, commit } = c);
          else source = 'workspace';
        } else if (c) ({ source, commit } = c);
        else source = resolved === undefined ? 'registry' : 'tarball';
      }
      // R85a: every entry that can be reported as a registry/remote package has a validated name; only
      // workspace members and links, whose "name" is a folder basename in this repository, are exempt.
      if (source !== 'workspace' && source !== 'link' && !isValidPackageName(name)) throw bad('has an invalid package name');
      const pkg: ResolvedPackage = {
        name,
        version: version ?? '',
        source,
        hasInstallScript,
        lockfile: lockfilePath,
      };
      if (outResolved !== undefined) pkg.resolved = outResolved;
      if (outIntegrity !== undefined) pkg.integrity = outIntegrity;
      if (commit !== undefined) pkg.commit = commit;
      const line = lines.get(key);
      if (line !== undefined) pkg.line = line;
      out.push(pkg);
    }
    return out;
  },
};
