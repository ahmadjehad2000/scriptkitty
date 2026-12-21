import type { ResolvedPackage, Source } from '../core/model.js';
import { parseStrictYaml, StrictYamlError } from '../util/yamlstrict.js';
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

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `name@rest` split at the first '@' after a possible scope marker. */
function splitKey(key: string): { name: string; rest: string } | undefined {
  const at = key.indexOf('@', 1);
  if (at < 0) return undefined;
  const name = key.slice(0, at);
  const rest = key.slice(at + 1);
  if (name === '' || rest === '') return undefined;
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
      if (!(base in pkgs)) {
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

      let r: Resolved;
      let version = versionField ?? sk.rest;
      if (type === GIT_TYPE || commitF !== undefined || repo !== undefined) {
        r = { source: 'git' };
        if (repo !== undefined) r.resolved = repo;
        else if (tarball !== undefined) r.resolved = tarball;
        if (commitF !== undefined && HEX40.test(commitF)) r.commit = commitF.toLowerCase();
      } else if (type === 'directory' || directory !== undefined) {
        r = { source: 'file' };
        if (directory !== undefined) r.resolved = directory;
      } else if (tarball !== undefined) {
        const cl = CODELOAD.exec(tarball);
        if (cl) r = { source: 'git', resolved: tarball, commit: cl[1]!.toLowerCase() };
        else if (tarball.startsWith('file:')) r = { source: 'file', resolved: tarball };
        else if (/^https?:\/\//i.test(tarball)) {
          const cut = tarball.search(/[?#]/);
          const p = cut >= 0 ? tarball.slice(0, cut) : tarball;
          const isUrlKey = /^(https?:|git\+|git:|file:|link:)/i.test(sk.rest);
          r = { source: !isUrlKey && p.includes('/-/') && p.endsWith('.tgz') ? 'registry' : 'tarball', resolved: tarball };
        } else throw bad('has an unsupported "tarball" URL');
        if (integrity !== undefined) r.integrity = integrity;
      } else if (integrity !== undefined) {
        r = { source: 'registry', integrity };
      } else if (type === 'variations') {
        r = { source: 'tarball' };
        version = versionField ?? sk.rest;
      } else {
        throw bad(type !== undefined ? 'has an unsupported resolution type' : 'has no usable "resolution"');
      }
      if (r.source === 'git' && integrity !== undefined) r.integrity = integrity;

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
          if (!isObj(draw) || typeof draw['version'] !== 'string' || dname === '') {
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
