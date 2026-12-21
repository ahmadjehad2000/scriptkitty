import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { sha256Hex } from '../core/canonical.js';

export interface Cache {
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, data: Uint8Array): Promise<void>;
}

export function defaultCacheDir(env: Record<string, string | undefined>): string {
  const xdg = env['XDG_CACHE_HOME'];
  return xdg !== undefined && xdg !== '' ? join(xdg, 'scriptkitty') : join(homedir(), '.cache', 'scriptkitty');
}

/**
 * Content-addressed by key: file name is sha256(key). Writes are atomic (temp
 * file + rename). Reads are best-effort; callers must re-verify contents,
 * because the directory is not trusted.
 */
export function createFsCache(dir: string): Cache {
  return {
    async get(key) {
      try {
        return new Uint8Array(await readFile(join(dir, sha256Hex(key))));
      } catch {
        return undefined;
      }
    },
    async put(key, data) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const final = join(dir, sha256Hex(key));
      const tmp = `${final}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        await writeFile(tmp, data, { mode: 0o600 });
        await rename(tmp, final);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    },
  };
}
