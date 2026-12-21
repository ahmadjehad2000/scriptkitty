import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { UsageError } from '../core/model.js';
import { quoteClip } from './lines.js';

export type ReadFile = (relPath: string) => Promise<string | undefined>;

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Read files under `root`. Rejects escaping paths and symlinks pointing outside root. Missing file → undefined. */
export function fsReader(root: string): ReadFile {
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
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') {
        return undefined;
      }
      throw e;
    }
    rootReal ??= fs.realpath(rootAbs);
    const rr = await rootReal;
    if (real !== rr && !real.startsWith(rr.endsWith(path.sep) ? rr : rr + path.sep)) {
      throw new UsageError(`path ${quoteClip(relPath)} resolves outside the project root`);
    }
    const st = await fs.stat(real);
    if (!st.isFile()) return undefined;
    if (st.size > MAX_FILE_BYTES) throw new UsageError(`file too large: ${quoteClip(relPath)}`);
    return fs.readFile(real, 'utf8');
  };
}
