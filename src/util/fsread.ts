import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants, type Dirent } from 'node:fs';
import * as path from 'node:path';
import { UsageError } from '../core/model.js';
import { quoteClip } from './lines.js';

/** One directory entry: a directory, a regular file, or anything else (symlink, submodule, device...). */
export interface DirEntry {
  name: string;
  kind: 'dir' | 'file' | 'other';
  /** R78: an 'other' entry that is a symbolic link (compared by target). */
  symlink?: true;
  /** R78: an 'other' entry that is a git submodule (gitlink, mode 160000): the commit it records. */
  gitlink?: string;
}

/**
 * R52: the entries of a directory of the same tree a ReadFile reads (`''` is the root), or undefined when
 * there is no directory there. Same path rules as reading; throws UsageError on an unsafe path.
 */
export type ListDir = (relDir: string) => Promise<DirEntry[] | undefined>;

/**
 * R67c: the SHA-256 and size of a file's raw bytes (what `read` decodes as UTF-8, before any decoding), or
 * undefined when there is no regular file there. Same path and size rules as reading.
 */
export type DigestFile = (relPath: string) => Promise<{ sha256: string; size: number } | undefined>;

/**
 * R70: the target of a symbolic link, as written (never followed), or undefined when there is no symbolic link
 * there. Same path rules as reading.
 */
export type LinkTarget = (relPath: string) => Promise<string | undefined>;

/** R78b: the commit a submodule (gitlink) at `relPath` records; undefined when there is none there. */
export type GitlinkOf = (relPath: string) => Promise<string | undefined>;

/**
 * Read a file of a tree; `list`, when the tree can be listed, names a directory's entries; `digest`, when the
 * tree can hash files, gives their raw bytes' SHA-256; `linkTarget`, when it can read links, a symlink's target;
 * `gitlink`, in a git tree, the commit a submodule at a path records.
 */
export type ReadFile = ((relPath: string) => Promise<string | undefined>) & { list?: ListDir; digest?: DigestFile; linkTarget?: LinkTarget; gitlink?: GitlinkOf };

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Throws UsageError unless `relPath` is a plain relative path: no absolute, `..`, backslash or NUL. */
export function checkRel(relPath: string): void {
  if (
    relPath === '' ||
    relPath.includes('\0') ||
    relPath.includes('\\') ||
    relPath.startsWith('/') ||
    path.isAbsolute(relPath) ||
    relPath.split('/').includes('..')
  ) {
    throw new UsageError(`unsafe path ${quoteClip(relPath)}`);
  }
}

/** realpath of a file under root, or undefined when missing. Throws UsageError on escape. */
async function resolveInside(rootAbs: string, rootReal: Promise<string>, relPath: string): Promise<string | undefined> {
  checkRel(relPath);
  let real: string;
  try {
    real = await fs.realpath(path.resolve(rootAbs, relPath));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    if (code === 'ELOOP' || code === 'EACCES' || code === 'ENAMETOOLONG') {
      throw new UsageError(`cannot read ${quoteClip(relPath)}: ${code}`);
    }
    throw e;
  }
  const rr = await rootReal;
  if (real !== rr && !real.startsWith(rr.endsWith(path.sep) ? rr : rr + path.sep)) {
    throw new UsageError(`path ${quoteClip(relPath)} resolves outside the project root`);
  }
  return real;
}

/** Whether a regular file exists under root (same path rules as fsReader); never reads its content. */
export function fsExists(root: string): (relPath: string) => Promise<boolean> {
  const rootAbs = path.resolve(root);
  const rootReal = fs.realpath(rootAbs);
  rootReal.catch(() => undefined);
  return async (relPath) => {
    const real = await resolveInside(rootAbs, rootReal, relPath);
    if (real === undefined) return false;
    try {
      return (await fs.stat(real)).isFile();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw new UsageError(`cannot stat ${quoteClip(relPath)}: ${code ?? 'error'}`);
    }
  };
}

/**
 * Read files under `root`. Rejects escaping paths and symlinks pointing outside root. Missing file → undefined.
 * `list` reads a directory under root (realpath inside root, like read; a symlinked entry is kind 'other').
 */
export function fsReader(root: string, opts: { maxBytes?: number } = {}): ReadFile {
  const maxBytes = opts.maxBytes ?? MAX_FILE_BYTES;
  const rootAbs = path.resolve(root);
  const rootReal = fs.realpath(rootAbs);
  rootReal.catch(() => undefined);
  const list: ListDir = async (relDir) => {
    const real = relDir === '' ? await rootReal : await resolveInside(rootAbs, rootReal, relDir);
    if (real === undefined) return undefined;
    let ents: Dirent[];
    try {
      ents = await fs.readdir(real, { withFileTypes: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
      throw new UsageError(`cannot list ${quoteClip(relDir)}: ${code ?? 'error'}`);
    }
    return ents.map((d): DirEntry => {
      if (d.isDirectory()) return { name: d.name, kind: 'dir' };
      if (d.isFile()) return { name: d.name, kind: 'file' };
      return d.isSymbolicLink() ? { name: d.name, kind: 'other', symlink: true } : { name: d.name, kind: 'other' };
    });
  };
  const readBytes = async (relPath: string): Promise<Buffer | undefined> => {
    const real = await resolveInside(rootAbs, rootReal, relPath);
    if (real === undefined) return undefined;
    // Open the resolved path without following a final-component symlink, then stat and read the
    // same handle. Only the final component is protected from a swap; parent dirs are not.
    let fh: fs.FileHandle;
    try {
      fh = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return undefined;
      if (code === 'ELOOP' || code === 'EACCES' || code === 'EISDIR' || code === 'ENAMETOOLONG') {
        throw new UsageError(`cannot read ${quoteClip(relPath)}: ${code}`);
      }
      throw e;
    }
    try {
      const st = await fh.stat();
      if (!st.isFile()) return undefined;
      if (st.size > maxBytes) throw new UsageError(`file too large: ${quoteClip(relPath)}`);
      const buf = Buffer.allocUnsafe(maxBytes + 1 > st.size + 1 ? st.size + 1 : maxBytes + 1);
      let n = 0;
      while (n < buf.length) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
        if (bytesRead === 0) break;
        n += bytesRead;
      }
      if (n > maxBytes) throw new UsageError(`file too large: ${quoteClip(relPath)}`);
      return buf.subarray(0, n);
    } finally {
      await fh.close();
    }
  };
  const read = async (relPath: string): Promise<string | undefined> => (await readBytes(relPath))?.toString('utf8');
  const digest: DigestFile = async (relPath) => {
    const b = await readBytes(relPath);
    return b === undefined ? undefined : { sha256: createHash('sha256').update(b).digest('hex'), size: b.length };
  };
  const linkTarget: LinkTarget = async (relPath) => {
    checkRel(relPath);
    const parent = path.posix.dirname(relPath);
    const dir = parent === '.' ? await rootReal : await resolveInside(rootAbs, rootReal, parent);
    if (dir === undefined) return undefined;
    try {
      return await fs.readlink(path.join(dir, path.posix.basename(relPath)), 'utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EINVAL') return undefined;
      throw new UsageError(`cannot read the link ${quoteClip(relPath)}: ${code ?? 'error'}`);
    }
  };
  return Object.assign(read, { list, digest, linkTarget });
}
