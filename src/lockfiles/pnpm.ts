import { isValidPackageName } from './names.js';
import type { ResolvedPackage, Source } from '../core/model.js';
import { isObj, parseStrictYaml, StrictYamlError } from '../util/yamlstrict.js';
import { quoteClip, yamlSectionKeyLines } from '../util/lines.js';
import { LockfileError, type LockfileAdapter } from './types.js';

// spec (verified 2026-12-21 against pnpm 10.28.0, real `pnpm install` + `--lockfile-only` runs against the
// fake registry; fixture test/fixtures/pnpm/adapter is hand-trimmed from that output):
// - `lockfileVersion: '9.0'` (a quoted string); pnpm 10 still writes 9.0. Sections: importers, packages, snapshots.
// - `packages` keys are `name@version` (scoped `'@s/n@1.0.0'`), authoritative for `resolution`.
//   `snapshots` keys add peer suffixes `name@1.0.0(peer@1.0.0)` and carry no resolution.
// - registry: `resolution: {integrity}` (plus `tarball:` only when the URL is not the registry default).
// - tarball dep: key `name@<url>`, `resolution: {integrity?, tarball}`, `version: <semver>` field.
// - file dep: key `name@file:dir`, `resolution: {directory, type: directory}`, no version field.
// - link dep: only in importers, `version: link:<path>`; never in packages.
// - `requiresBuild` is NOT written by pnpm 10.28 for any package we generated (even with
//   hasInstallScript in the registry metadata, with or without --lockfile-only), so absence says nothing:
//   `true` -> true, otherwise 'unknown'. The field is accepted strictly (boolean only) where pnpm's
//   lockfile types define it (packages / snapshots entries).
// - NOT verifiable offline (no GitHub access), written from pnpm's lockfile types: git resolution
//   `{commit, repo, type: git}` and GitHub shorthand deps as `{tarball: https://codeload.github.com/o/r/tar.gz/<sha>}`.
//   Runtime entries use `{type: variations, variants}`; treated as an unverifiable tarball.

const GIT_TYPE = 'git';
const HEX40 = /^[0-9a-f]{40}$/i;
const CODELOAD = /^https:\/\/codeload\.github\.com\/[^/]+\/[^/]+\/tar\.gz\/([0-9a-f]{40})$/i;

/**
 * R107: pnpm 10's isGitHostedPkgUrl (fetching/pick-fetcher), which sends such a `tarball` to its gitHostedTarball
 * fetcher: preparePackage runs the package's prepare scripts and the files are repacked. pkgSnapshotToResolution
 * normalizes the URL (new URL(tarball, registry)) before pickFetcher reads it, so both spellings are checked.
 */
const gitHostedPrefix = (u: string): boolean =>
  (u.startsWith('https://codeload.github.com/') || u.startsWith('https://bitbucket.org/') || u.startsWith('https://gitlab.com/')) && u.includes('tar.gz');
function pnpmGitHosted(tarball: string): boolean {
  if (gitHostedPrefix(tarball)) return true;
  try {
    return gitHostedPrefix(new URL(tarball).toString());
  } catch {
    return false;
  }
}

/** `name@rest` split at the first '@' after a possible scope marker. */
function splitKey(key: string): { name: string; rest: string } | undefined {
  const at = key.indexOf('@', 1);
  if (at < 0) return undefined;
  const name = key.slice(0, at);
  const rest = key.slice(at + 1);
  if (name === '' || rest === '' || !isValidPackageName(name)) return undefined;
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    if (slash < 2 || slash === name.length - 1) return undefined;
  }
  return { name, rest };
}

const stripPeers = (k: string): string => {
  const p = k.indexOf('(');
  return p < 0 ? k : k.slice(0, p);
};

/** True when the URL path ends with the registry layout `/<name>/-/<basename>-<version>.tgz`. */
function registryLayout(url: string, name: string, version: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return false;
  }
  const base = name.slice(name.lastIndexOf('/') + 1);
  return path.endsWith(`/${name}/-/${base}-${version}.tgz`);
}

function parseYaml(content: string, path: string): unknown {
  try {
    return parseStrictYaml(content);
  } catch (e) {
    if (e instanceof StrictYamlError) throw new LockfileError(`${path}: ${e.message}`);
    throw e;
  }
}

interface Resolved {
  source: Source;
  resolved?: string;
  integrity?: string;
  commit?: string;
}

export const pnpmAdapter: LockfileAdapter = {
  pm: 'pnpm',
  filenames: ['pnpm-lock.yaml'],
  parse(content, lockfilePath) {
    const doc = parseYaml(content, lockfilePath);
    if (!isObj(doc)) throw new LockfileError(`${lockfilePath}: not a lockfile object`);
    const lv = doc['lockfileVersion'];
    const lvText = typeof lv === 'string' || typeof lv === 'number' ? String(lv) : undefined;
    if (lvText === undefined || !/^\d+(\.\d+)?$/.test(lvText)) {
      throw new LockfileError(`${lockfilePath}: missing or invalid lockfileVersion ${quoteClip(String(lv))}`);
    }
    if (Number.parseFloat(lvText) < 9) {
      throw new LockfileError(
        `${lockfilePath}: lockfileVersion ${quoteClip(lvText)} is not supported; regenerate with pnpm >=9`,
      );
    }
    const section = (name: string): Record<string, unknown> => {
      const v = doc[name];
      if (v === undefined || v === null) return {};
      if (!isObj(v)) throw new LockfileError(`${lockfilePath}: ${quoteClip(name)} is not an object`);
      return v;
    };
    const pkgs = section('packages');
    const snaps = section('snapshots');
    const importers = section('importers');

    let pkgLines = new Map<string, number>();
    try {
      pkgLines = yamlSectionKeyLines(content, 'packages');
    } catch {
      // cosmetic
    }

    const entry = (key: string, raw: unknown, what: string): Record<string, unknown> => {
      if (raw === null) return {};
      if (!isObj(raw)) throw new LockfileError(`${lockfilePath}: ${what} ${quoteClip(key)} is malformed`);
      return raw;
    };
    const reqBuild = (key: string, e: Record<string, unknown>): boolean => {
      const v = e['requiresBuild'];
      if (v === undefined) return false;
      if (typeof v !== 'boolean') {
        throw new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} has invalid "requiresBuild"`);
      }
      return v;
    };

    // snapshots only contribute peer variants: they must map onto a packages entry.
    const snapBuild = new Map<string, boolean>();
    for (const [skey, sraw] of Object.entries(snaps)) {
      const base = stripPeers(skey);
      if (!Object.hasOwn(pkgs, base)) {
        throw new LockfileError(`${lockfilePath}: snapshot ${quoteClip(skey)} has no matching "packages" entry`);
      }
      const rb = reqBuild(skey, entry(skey, sraw, 'snapshot'));
      snapBuild.set(base, (snapBuild.get(base) ?? false) || rb);
    }

    const out: ResolvedPackage[] = [];
    const seen = new Map<string, ResolvedPackage>();
    for (const [key, raw] of Object.entries(pkgs)) {
      const bad = (what: string): LockfileError =>
        new LockfileError(`${lockfilePath}: entry ${quoteClip(key)} ${what}`);
      const e = entry(key, raw, 'entry');
      const sk = splitKey(key);
      if (sk === undefined) throw bad('has no valid name@version key');
      const str = (o: Record<string, unknown>, f: string): string | undefined => {
        const v = o[f];
        if (v === undefined) return undefined;
        if (typeof v !== 'string' || v === '') throw bad(`has invalid "${f}"`);
        return v;
      };
      const versionField = str(e, 'version');
      const build = reqBuild(key, e) || (snapBuild.get(key) ?? false);
      const res = e['resolution'];
      if (!isObj(res)) throw bad('has no valid "resolution"');
      const integrity = str(res, 'integrity');
      const tarball = str(res, 'tarball');
      const type = str(res, 'type');
      const commitF = str(res, 'commit');
      const repo = str(res, 'repo');
      const directory = str(res, 'directory');
      // pnpm (nameVerFromPkgSnapshot) prefers the `version` field over the key remainder
      const version = versionField ?? sk.rest;
      const isUrlKey = /^(https?:|git\+|git:|file:|link:)/i.test(sk.rest);

      // Like pnpm (pickFetcher / pkgSnapshotToResolution), the fetcher is chosen by `resolution.type` ONLY.
      // Fields that belong to another fetcher are never trusted: they are an error, not a hint.
      const orphan = (f: string): LockfileError => bad(`has "${f}" without a matching resolution type`);
      let r: Resolved;
      if (type === GIT_TYPE) {
        if (repo === undefined || commitF === undefined) throw bad('has git resolution without "repo" and "commit"');
        if (directory !== undefined) throw orphan('directory');
        r = { source: 'git', resolved: repo };
        if (HEX40.test(commitF)) r.commit = commitF.toLowerCase();
      } else if (type === 'directory') {
        if (directory === undefined) throw bad('has directory resolution without "directory"');
        if (commitF !== undefined) throw orphan('commit');
        if (repo !== undefined) throw orphan('repo');
        r = { source: 'file', resolved: directory };
      } else if (type === 'variations') {
        r = { source: 'tarball' };
      } else if (type !== undefined) {
        throw bad(`has unsupported resolution type ${quoteClip(type)}`);
      } else {
        if (commitF !== undefined) throw orphan('commit');
        if (repo !== undefined) throw orphan('repo');
        if (directory !== undefined) throw orphan('directory');
        if (tarball !== undefined) {
          const cl = CODELOAD.exec(tarball);
          if (cl) r = { source: 'git', resolved: tarball, commit: cl[1]!.toLowerCase() };
          else if (tarball.startsWith('file:')) r = { source: 'file', resolved: tarball };
          else if (/^https?:\/\//i.test(tarball)) {
            r = { source: !isUrlKey && !pnpmGitHosted(tarball) && registryLayout(tarball, sk.name, version) ? 'registry' : 'tarball', resolved: tarball };
          } else throw bad('has an unsupported "tarball" URL');
        } else if (integrity !== undefined) {
          r = { source: 'registry' };
        } else {
          throw bad('has no usable "resolution"');
        }
        if (integrity !== undefined) r.integrity = integrity;
      }

      const dedupe = [sk.name, version, r.source, r.resolved ?? '', r.integrity ?? '', r.commit ?? ''].join('\0');
      const prior = seen.get(dedupe);
      if (prior !== undefined) {
        if (build) prior.hasInstallScript = true;
        continue;
      }
      const pkg: ResolvedPackage = {
        name: sk.name,
        version,
        source: r.source,
        hasInstallScript: build ? true : 'unknown',
        lockfile: lockfilePath,
      };
      if (r.resolved !== undefined) pkg.resolved = r.resolved;
      if (r.integrity !== undefined) pkg.integrity = r.integrity;
      if (r.commit !== undefined) pkg.commit = r.commit;
      const line = pkgLines.get(key);
      if (line !== undefined) pkg.line = line;
      seen.set(dedupe, pkg);
      out.push(pkg);
    }

    // `link:` dependencies live only in importers. Workspace importers themselves carry no name/version
    // in the lockfile, so they are not emitted.
    const links = new Set<string>();
    for (const [ipath, iraw] of Object.entries(importers)) {
      const imp = entry(ipath, iraw, 'importer');
      for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        const g = imp[group];
        if (g === undefined || g === null) continue;
        if (!isObj(g)) throw new LockfileError(`${lockfilePath}: importer ${quoteClip(ipath)} has invalid "${group}"`);
        for (const [dname, draw] of Object.entries(g)) {
          if (!isObj(draw) || typeof draw['version'] !== 'string' || !isValidPackageName(dname)) {
            throw new LockfileError(`${lockfilePath}: dependency ${quoteClip(dname)} in importer ${quoteClip(ipath)} is malformed`);
          }
          const v = draw['version'];
          if (!v.startsWith('link:')) continue;
          const target = v.slice('link:'.length);
          const id = `${dname}\0${target}`;
          if (links.has(id)) continue;
          links.add(id);
          out.push({
            name: dname,
            version: '',
            source: 'link',
            resolved: target,
            hasInstallScript: false,
            lockfile: lockfilePath,
          });
        }
      }
    }
    return out;
  },
};
