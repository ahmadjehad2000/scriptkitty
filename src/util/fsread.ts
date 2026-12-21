import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as path from 'node:path';
import { UsageError } from '../core/model.js';
import { quoteClip } from './lines.js';

export type ReadFile = (relPath: string) => Promise<string | undefined>;

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Read files under `root`. Rejects escaping paths and symlinks pointing outside root. Missing file → undefined. */
export function fsReader(root: string, opts: { maxBytes?: number } = {}): ReadFile {
  const maxBytes = opts.maxBytes ?? MAX_FILE_BYTES;
  const rootAbs = path.resolve(root);
  let rootReal: Promise<string> | undefined;
  return async (relPath: string) => {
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
    const full = path.resolve(rootAbs, relPath);
    let real: string;
    try {
      real = await fs.realpath(full);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
      if (code === 'ELOOP' || code === 'EACCES') throw new UsageError(`cannot read ${quoteClip(relPath)}: ${code}`);
      throw e;
    }
    rootReal ??= fs.realpath(rootAbs);
    const rr = await rootReal;
    if (real !== rr && !real.startsWith(rr.endsWith(path.sep) ? rr : rr + path.sep)) {
      throw new UsageError(`path ${quoteClip(relPath)} resolves outside the project root`);
    }
    // Open once, then stat and read the same handle (no check/read race).
    let fh: fs.FileHandle;
    try {
      fh = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return undefined;
      if (code === 'ELOOP' || code === 'EACCES' || code === 'EISDIR') {
        throw new UsageError(`cannot read ${quoteClip(relPath)}: ${code}`);
      }
      throw e;
    }
    try {
      const st = await fh.stat();
      if (!st.isFile()) return undefined;
      if (st.size > maxBytes) throw new UsageError(`file too large: ${quoteClip(relPath)}`);
      return await fh.readFile('utf8');
    } finally {
      await fh.close();
    }
  };
}
