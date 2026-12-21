import type { ReadFile } from '../util/fsread.js';
import { LockfileError, type LockfileAdapter } from './types.js';
import { npmAdapter } from './npm.js';

const adapters: LockfileAdapter[] = [];

/** Later tasks append adapters here. Idempotent. */
export function registerAdapter(adapter: LockfileAdapter): void {
  if (!adapters.includes(adapter)) adapters.push(adapter);
}

registerAdapter(npmAdapter);

const ORDER = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'deno.lock',
] as const;

export async function detectLockfiles(
  read: ReadFile,
): Promise<{ path: string; adapter: LockfileAdapter; content: string }[]> {
  const out: { path: string; adapter: LockfileAdapter; content: string }[] = [];
  let sawAny = false;
  for (const name of ORDER) {
    const content = await read(name);
    if (content === undefined) continue;
    sawAny = true;
    // npm prefers shrinkwrap over package-lock when both exist.
    if (name === 'package-lock.json' && (await read('npm-shrinkwrap.json')) !== undefined) continue;
    const adapter = adapters.find((a) => a.filenames.includes(name) && (a.accepts?.(content) ?? true));
    if (adapter) out.push({ path: name, adapter, content });
  }
  if (out.length === 0) {
    if ((await read('bun.lockb')) !== undefined) {
      throw new LockfileError(
        'bun.lockb is a binary lockfile and cannot be read; run `bun install --save-text-lockfile` to produce bun.lock',
      );
    }
    throw new LockfileError(
      sawAny ? 'no supported lockfile found (found lockfile formats without an available adapter)' : 'no supported lockfile found',
    );
  }
  return out;
}
