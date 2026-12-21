import { constants as fsConstants, mkdir, open, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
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
export function createFsCache(dir: string, maxBytes = 200 * 1024 * 1024): Cache {
  return {
    async get(key) {
      const file = join(dir, sha256Hex(key));
      let fh: FileHandle | undefined;
      try {
        // One handle for check and read: no stat-then-read race. O_NOFOLLOW (where the platform
        // has it) refuses a planted symlink (to /dev/zero, another file...); O_NONBLOCK keeps a
        // planted FIFO from blocking the open. Anything but a regular file is then a miss.
        const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
        fh = await open(file, flags);
        const st = await fh.stat();
        if (!st.isFile()) return undefined;
        if (st.size > maxBytes) {
          await fh.close();
          fh = undefined;
          await rm(file, { force: true });
          return undefined;
        }
        const buf = new Uint8Array(st.size);
        let off = 0;
        while (off < buf.length) {
          const { bytesRead } = await fh.read(buf, off, buf.length - off, off);
          if (bytesRead === 0) return undefined; // truncated underneath us
          off += bytesRead;
        }
        return buf;
      } catch {
        return undefined;
      } finally {
        await fh?.close().catch(() => undefined);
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
