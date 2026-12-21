/**
 * R107 (P-R3-1): how npm 10 reads a lockfile `resolved` value, mirrored from the modules npm 10.9.9 bundles:
 * hosted-git-info 8.1.0 (`parseUrl`, `fromUrl`, the five hosts' `extract`) as npm-package-arg 12.0.2 calls it.
 * Arborist's loadVirtual passes every `resolved` through consistentResolve → npa(), and npa() makes a git
 * dependency of whatever hosted-git-info recognizes (pacote's GitFetcher then skips the integrity check); reify
 * passes the URL it fetches (after replace-registry-host) through npa() again. test/unit/npm-resolved.diff.test.ts
 * compares this mirror with npm's own modules over a URL corpus.
 *
 * Pure string and WHATWG URL work: no dependency, the same on every runtime.
 */

interface Segments {
  user: string | null | undefined;
  project: string | undefined;
  committish: string | undefined;
}

interface Host {
  protocols: readonly string[];
  extract(url: URL): Segments | undefined;
}

const HOSTS: Readonly<Record<string, Host>> = {
  github: {
    protocols: ['git:', 'http:', 'git+ssh:', 'git+https:', 'ssh:', 'https:'],
    extract(url) {
      const parts = url.pathname.split('/', 5);
      const user = parts[1];
      let project = parts[2];
      const type = parts[3];
      let committish = parts[4];
      if (type && type !== 'tree') return undefined;
      if (!type) committish = url.hash.slice(1);
      if (project && project.endsWith('.git')) project = project.slice(0, -4);
      if (!user || !project) return undefined;
      return { user, project, committish };
    },
  },
  bitbucket: {
    protocols: ['git+ssh:', 'git+https:', 'ssh:', 'https:'],
    extract(url) {
      const parts = url.pathname.split('/', 4);
      const user = parts[1];
      let project = parts[2];
      if (parts[3] === 'get') return undefined;
      if (project && project.endsWith('.git')) project = project.slice(0, -4);
      if (!user || !project) return undefined;
      return { user, project, committish: url.hash.slice(1) };
    },
  },
  gitlab: {
    protocols: ['git+ssh:', 'git+https:', 'ssh:', 'https:'],
    extract(url) {
      const path = url.pathname.slice(1);
      if (path.includes('/-/') || path.includes('/archive.tar.gz')) return undefined;
      const segments = path.split('/');
      let project = segments.pop()!;
      if (project.endsWith('.git')) project = project.slice(0, -4);
      const user = segments.join('/');
      if (!user || !project) return undefined;
      return { user, project, committish: url.hash.slice(1) };
    },
  },
  gist: {
    protocols: ['git:', 'git+ssh:', 'git+https:', 'ssh:', 'https:'],
    extract(url) {
      const parts = url.pathname.split('/', 4);
      let user: string | null | undefined = parts[1];
      let project = parts[2];
      if (parts[3] === 'raw') return undefined;
      if (!project) {
        if (!user) return undefined;
        project = user;
        user = null;
      }
      if (project.endsWith('.git')) project = project.slice(0, -4);
      return { user, project, committish: url.hash.slice(1) };
    },
  },
  sourcehut: {
    protocols: ['git+ssh:', 'https:'],
    extract(url) {
      const parts = url.pathname.split('/', 4);
      const user = parts[1];
      let project = parts[2];
      if (parts[3] === 'archive') return undefined;
      if (project && project.endsWith('.git')) project = project.slice(0, -4);
      if (!user || !project) return undefined;
      return { user, project, committish: url.hash.slice(1) };
    },
  },
};

const BY_DOMAIN: ReadonlyMap<string, string> = new Map([
  ['github.com', 'github'],
  ['bitbucket.org', 'bitbucket'],
  ['gitlab.com', 'gitlab'],
  ['gist.github.com', 'gist'],
  ['git.sr.ht', 'sourcehut'],
]);
const BY_SHORTCUT: ReadonlyMap<string, string> = new Map([...BY_DOMAIN.values()].map((h) => [`${h}:`, h]));
/** hosted-git-info's protocol table (its own plus one `<host>:` shortcut per host). */
const PROTOCOLS: ReadonlySet<string> = new Set(['git+ssh:', 'ssh:', 'git+https:', 'git:', 'http:', 'https:', 'git+http:', ...BY_SHORTCUT.keys()]);

const safeUrl = (u: string): URL | undefined => {
  try {
    return new URL(u);
  } catch {
    return undefined;
  }
};

/** `str.lastIndexOf(char)` before the first `beforeChar` (anywhere when there is none). */
const lastIndexOfBefore = (str: string, char: string, beforeChar: string): number => {
  const start = str.indexOf(beforeChar);
  return str.lastIndexOf(char, start > -1 ? start : Infinity);
};

/** hosted-git-info's correctProtocol: `git:host:path` and scheme-less forms get a `//` (or `git+ssh://`). */
function correctProtocol(arg: string): string {
  const firstColon = arg.indexOf(':');
  if (PROTOCOLS.has(arg.slice(0, firstColon + 1))) return arg;
  const firstAt = arg.indexOf('@');
  if (firstAt > -1) return firstAt > firstColon ? `git+ssh://${arg}` : arg;
  if (arg.indexOf('//') === firstColon + 1) return arg;
  return `${arg.slice(0, firstColon + 1)}//${arg.slice(firstColon + 1)}`;
}

/** hosted-git-info's correctUrl: an scp-style `host:path` becomes `host/path`; no scheme at all gets `git+ssh://`. */
function correctUrl(giturl: string): string {
  const firstAt = lastIndexOfBefore(giturl, '@', '#');
  const lastColonBeforeHash = lastIndexOfBefore(giturl, ':', '#');
  let u = giturl;
  if (lastColonBeforeHash > firstAt) u = `${u.slice(0, lastColonBeforeHash)}/${u.slice(lastColonBeforeHash + 1)}`;
  if (lastIndexOfBefore(u, ':', '#') === -1 && u.indexOf('//') === -1) u = `git+ssh://${u}`;
  return u;
}

/** hosted-git-info's parseUrl: WHATWG, else after correctUrl; with fromUrl's protocol table, correctProtocol first. */
function parseGitUrl(giturl: string, withProtocols: boolean): URL | undefined {
  const withProtocol = withProtocols ? correctProtocol(giturl) : giturl;
  return safeUrl(withProtocol) ?? safeUrl(correctUrl(withProtocol));
}

/**
 * hosted-git-info's public `parseUrl` (no protocol table), which reify's #registryResolved uses to read the host and
 * path of a `resolved` (undefined: npm cannot read it and drops the entry from the tree).
 */
export const npmParseUrl = (giturl: string): URL | undefined => parseGitUrl(giturl, false);

/** hosted-git-info's isGitHubShorthand (`user/repo`, optionally `#ref`). */
function isGitHubShorthand(arg: string): boolean {
  const firstHash = arg.indexOf('#');
  const firstSlash = arg.indexOf('/');
  const secondSlash = arg.indexOf('/', firstSlash + 1);
  const firstColon = arg.indexOf(':');
  const firstSpace = /\s/.exec(arg);
  const firstAt = arg.indexOf('@');
  const spaceOnlyAfterHash = !firstSpace || (firstHash > -1 && firstSpace.index > firstHash);
  const atOnlyAfterHash = firstAt === -1 || (firstHash > -1 && firstAt > firstHash);
  const colonOnlyAfterHash = firstColon === -1 || (firstHash > -1 && firstColon > firstHash);
  const secondSlashOnlyAfterHash = secondSlash === -1 || (firstHash > -1 && secondSlash > firstHash);
  const hasSlash = firstSlash > 0;
  const doesNotEndWithSlash = firstHash > -1 ? arg[firstHash - 1] !== '/' : !arg.endsWith('/');
  const doesNotStartWithDot = !arg.startsWith('.');
  return spaceOnlyAfterHash && hasSlash && doesNotEndWithSlash && doesNotStartWithDot && atOnlyAfterHash && colonOnlyAfterHash && secondSlashOnlyAfterHash;
}

/**
 * fromUrl looks hosts up in plain objects, so a hostname that names an Object.prototype member (`constructor`,
 * `__proto__`, or any case of those for a non-special scheme, whose host WHATWG does not lower-case) finds a
 * function, and hosted-git-info then throws a TypeError: npm-package-arg throws and npm installs nothing.
 */
export const NPM_THROWS = 'throws';

export interface HostedGit {
  /** github, bitbucket, gitlab, gist or sourcehut */
  host: string;
  /** The ref npm checks out (decoded), or '' / 'undefined' as hosted-git-info leaves it. */
  committish: string;
}

/**
 * hosted-git-info's fromUrl: the git host npm reads `giturl` as, undefined (not a hosted-git spec), or NPM_THROWS.
 */
export function hostedGitOf(giturl: string): HostedGit | typeof NPM_THROWS | undefined {
  if (giturl === '') return undefined;
  const parsed = parseGitUrl(isGitHubShorthand(giturl) ? `github:${giturl}` : giturl, true);
  if (parsed === undefined) return undefined;
  const shortcut = BY_SHORTCUT.get(parsed.protocol);
  const hostname = parsed.hostname.startsWith('www.') ? parsed.hostname.slice(4) : parsed.hostname;
  const host = shortcut ?? BY_DOMAIN.get(hostname);
  if (host === undefined) return hostname in Object.prototype ? NPM_THROWS : undefined;
  try {
    if (shortcut !== undefined) {
      let pathname = parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : parsed.pathname;
      const firstAt = pathname.indexOf('@');
      if (firstAt > -1) pathname = pathname.slice(firstAt + 1);
      const lastSlash = pathname.lastIndexOf('/');
      if (lastSlash > -1) {
        decodeURIComponent(pathname.slice(0, lastSlash));
        decodeURIComponent(pathname.slice(lastSlash + 1));
      } else decodeURIComponent(pathname);
      return { host, committish: parsed.hash ? decodeURIComponent(parsed.hash.slice(1)) : '' };
    }
    const info = HOSTS[host]!;
    if (!info.protocols.includes(parsed.protocol)) return undefined;
    const segments = info.extract(parsed);
    if (segments === undefined) return undefined;
    if (segments.user) decodeURIComponent(segments.user);
    decodeURIComponent(String(segments.project));
    return { host, committish: decodeURIComponent(String(segments.committish)) };
  } catch (e) {
    if (e instanceof URIError) return undefined;
    throw e;
  }
}

/** npm-package-arg's file specs (POSIX and Windows rules alike, so the answer is the same on every platform). */
const FILE_SPEC = /^(?:[.]|~[/]|[/\\]|[a-zA-Z]:)/;

/**
 * Whether npm (npm-package-arg) reads a lockfile `resolved` as a hosted-git dependency: not a file or `npm:` alias
 * spec, and recognized by hosted-git-info.
 */
export function npmHostedGit(resolved: string): HostedGit | typeof NPM_THROWS | undefined {
  const lower = resolved.toLowerCase();
  if (lower.startsWith('file:') || lower.startsWith('npm:') || FILE_SPEC.test(resolved)) return undefined;
  return hostedGitOf(resolved);
}
