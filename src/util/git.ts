/**
 * Read files as of a git revision (the `--base` side of a check). Only `git` is spawned, via
 * execFile (no shell); user strings are validated before they reach its argv.
 *
 * The ref is resolved once to a commit SHA (`rev-parse --verify --quiet <ref>^{commit}`); an
 * unknown ref is a usage error that points at shallow CI checkouts (Review Focus 5) rather than a
 * silent empty base. Paths are relative to `cwd` (which may be a subdirectory of the repository)
 * and are looked up with `ls-tree --full-tree` under the repository prefix, so `:` or pathspec
 * characters in a path are never parsed as revision syntax; the blob is then read raw by object id
 * with `cat-file blob` (no textconv), after a size check against the same limit as fsReader.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { UsageError } from '../core/model.js';
import { checkRel, MAX_FILE_BYTES, type DigestFile, type DirEntry, type GitlinkOf, type LinkTarget, type ReadFile } from './fsread.js';
import { quoteClip } from './lines.js';

export interface GitReader {
  read: ReadFile;
  /** Whether `rel` is a regular file (non-symlink blob) at the ref. */
  exists(rel: string): Promise<boolean>;
}

const REF_RE = /^[A-Za-z0-9._/@^~{}-]+$/;
const OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_BUFFER = 64 * 1024 * 1024;

interface Run {
  code: number;
  stdout: Buffer;
  stderr: string;
}

function git(cwd: string, args: string[]): Promise<Run> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: MAX_BUFFER, encoding: 'buffer', windowsHide: true }, (err, stdout, stderr) => {
      const errText = stderr.toString('utf8');
      if (err === null) return resolve({ code: 0, stdout, stderr: errText });
      const code = (err as NodeJS.ErrnoException).code as unknown;
      if (typeof code === 'number') return resolve({ code, stdout, stderr: errText });
      const signal = (err as { signal?: unknown }).signal;
      if (typeof signal === 'string') return reject(new UsageError(`git was terminated by ${signal}`));
      if (code === 'ENOENT') return reject(new UsageError(`cannot run git in ${quoteClip(cwd)}: ENOENT`));
      if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new UsageError('git output exceeded the size limit'));
      reject(err);
    });
  });
}

const firstLine = (s: string): string => quoteClip(s.trim().split('\n')[0] ?? '');

interface Entry {
  mode: string;
  type: string;
  oid: string;
  size: number;
}

/**
 * `what` names the revision in messages: `base ref` for `--base`, `head commit` for R71's head reader.
 */
export function gitReader(cwd: string, ref: string, what = 'base ref'): GitReader {
  if (ref.startsWith('-') || !REF_RE.test(ref)) throw new UsageError(`invalid base ref ${quoteClip(ref)}`);

  let resolved: Promise<{ sha: string; prefix: string }> | undefined;
  const resolveRef = (): Promise<{ sha: string; prefix: string }> =>
    (resolved ??= (async () => {
      const top = await git(cwd, ['rev-parse', '--show-prefix']);
      if (top.code !== 0) throw new UsageError(`--base needs a git repository: ${firstLine(top.stderr)}`);
      const prefix = top.stdout.toString('utf8').replace(/\r?\n$/, '');
      const v = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      const sha = v.stdout.toString('utf8').trim();
      if (v.code !== 0 || !OID_RE.test(sha)) {
        throw new UsageError(`base ref ${quoteClip(ref)} not found; in CI use actions/checkout with fetch-depth: 0`);
      }
      return { sha, prefix };
    })());

  async function entry(rel: string): Promise<Entry | undefined> {
    checkRel(rel);
    const { sha, prefix } = await resolveRef();
    const path = prefix + rel;
    const r = await git(cwd, ['--literal-pathspecs', 'ls-tree', '-z', '-l', '--full-tree', sha, '--', path]);
    if (r.code !== 0) throw new UsageError(`cannot look up ${quoteClip(rel)} at ${what}: ${firstLine(r.stderr)}`);
    for (const rec of r.stdout.toString('utf8').split('\0')) {
      const tab = rec.indexOf('\t');
      if (tab < 0 || rec.slice(tab + 1) !== path) continue;
      const [mode = '', type = '', oid = '', size = ''] = rec.slice(0, tab).split(/ +/);
      return { mode, type, oid, size: type === 'blob' ? Number(size) : 0 };
    }
    return undefined;
  }

  /** R52: the entries of the tree at `rel` ('' = cwd) at the ref; undefined when that is not a tree. */
  async function list(rel: string): Promise<DirEntry[] | undefined> {
    if (rel !== '') checkRel(rel);
    const { sha, prefix } = await resolveRef();
    const dir = rel === '' ? prefix : `${prefix}${rel}/`;
    const args = ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', sha];
    if (dir !== '') args.push('--', dir);
    const r = await git(cwd, args);
    if (r.code !== 0) throw new UsageError(`cannot list ${quoteClip(rel)} at ${what}: ${firstLine(r.stderr)}`);
    const out: DirEntry[] = [];
    for (const rec of r.stdout.toString('utf8').split('\0')) {
      const tab = rec.indexOf('\t');
      if (tab < 0) continue;
      const p = rec.slice(tab + 1);
      if (!p.startsWith(dir) || p.length === dir.length || p.slice(dir.length).includes('/')) continue;
      const [mode = '', type = '', oid = ''] = rec.slice(0, tab).split(/ +/);
      const name = p.slice(dir.length);
      if (type === 'tree') out.push({ name, kind: 'dir' });
      else if (type === 'blob' && mode !== '120000') out.push({ name, kind: 'file' });
      else if (type === 'blob') out.push({ name, kind: 'other', symlink: true });
      // R78: a submodule (gitlink) is the commit it records
      else if (type === 'commit' && mode === '160000' && OID_RE.test(oid)) out.push({ name, kind: 'other', gitlink: oid });
      else out.push({ name, kind: 'other' });
    }
    return out.length === 0 ? undefined : out;
  }

  async function readBytes(rel: string): Promise<Buffer | undefined> {
    const e = await entry(rel);
    if (e === undefined || e.type !== 'blob') return undefined;
    if (e.mode === '120000') throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: symbolic link`);
    if (!OID_RE.test(e.oid)) throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: unexpected git output`);
    if (!(e.size <= MAX_FILE_BYTES)) throw new UsageError(`file too large: ${quoteClip(rel)}`);
    const r = await git(cwd, ['cat-file', 'blob', e.oid]);
    if (r.code !== 0) throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: ${firstLine(r.stderr)}`);
    if (r.stdout.length > MAX_FILE_BYTES) throw new UsageError(`file too large: ${quoteClip(rel)}`);
    return r.stdout;
  }

  const read = async (rel: string): Promise<string | undefined> => (await readBytes(rel))?.toString('utf8');
  const digest: DigestFile = async (rel) => {
    const b = await readBytes(rel);
    return b === undefined ? undefined : { sha256: createHash('sha256').update(b).digest('hex'), size: b.length };
  };

  const linkTarget: LinkTarget = async (rel) => {
    const e = await entry(rel);
    if (e === undefined || e.type !== 'blob' || e.mode !== '120000') return undefined;
    if (!OID_RE.test(e.oid)) throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: unexpected git output`);
    if (!(e.size <= MAX_FILE_BYTES)) throw new UsageError(`file too large: ${quoteClip(rel)}`);
    const r = await git(cwd, ['cat-file', 'blob', e.oid]);
    if (r.code !== 0) throw new UsageError(`cannot read ${quoteClip(rel)} at ${what}: ${firstLine(r.stderr)}`);
    return r.stdout.toString('utf8');
  };

  const gitlink: GitlinkOf = async (rel) => {
    const e = await entry(rel);
    return e !== undefined && e.type === 'commit' && e.mode === '160000' && OID_RE.test(e.oid) ? e.oid : undefined;
  };

  return {
    read: Object.assign(read, { list, digest, linkTarget, gitlink }),
    async exists(rel) {
      // A symlink is not a file read() would return, so it does not exist either.
      const e = await entry(rel);
      return e !== undefined && e.type === 'blob' && e.mode !== '120000';
    },
  };
}

/**
 * R71: a reader of the commit checked out in `cwd` (HEAD, resolved once to its SHA), for the committed-artifact
 * scans: what an install or a restored CI cache left in the working tree is not committed. Undefined when there
 * is none to read (git cannot run, `cwd` is not inside a work tree, or HEAD has no commit yet); the caller then
 * reads the working tree, which counts more as committed, never less.
 */
export async function gitHeadReader(cwd: string): Promise<GitReader | undefined> {
  const sha = await gitHeadSha(cwd);
  return sha === undefined ? undefined : gitReader(cwd, sha, 'head commit');
}

/** The commit checked out in `cwd`, or undefined when git cannot run, `cwd` is not in a work tree, or HEAD has no commit. */
export async function gitHeadSha(cwd: string): Promise<string | undefined> {
  let r: Run;
  try {
    r = await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  } catch (e) {
    if (e instanceof UsageError) return undefined;
    throw e;
  }
  const sha = r.stdout.toString('utf8').trim();
  return r.code === 0 && OID_RE.test(sha) ? sha : undefined;
}
