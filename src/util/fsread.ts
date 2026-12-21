import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as path from 'node:path';
import { UsageError } from '../core/model.js';
import { quoteClip } from './lines.js';

export type ReadFile = (relPath: string) => Promise<string | undefined>;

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

/** Read files under `root`. Rejects escaping paths and symlinks pointing outside root. Missing file → undefined. */
export function fsReader(root: string, opts: { maxBytes?: number } = {}): ReadFile {
  const maxBytes = opts.maxBytes ?? MAX_FILE_BYTES;
  const rootAbs = path.resolve(root);
  const rootReal = fs.realpath(rootAbs);
  rootReal.catch(() => undefined);
  return async (relPath: string) => {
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
      return buf.toString('utf8', 0, n);
    } finally {
      await fh.close();
    }
  };
}
