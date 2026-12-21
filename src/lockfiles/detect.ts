import type { ReadFile } from '../util/fsread.js';
import { LockfileError, NoLockfileError, type LockfileAdapter } from './types.js';
import { npmAdapter } from './npm.js';
import { pnpmAdapter } from './pnpm.js';
import { yarnClassicAdapter } from './yarn-classic.js';

/** Only a binary lockfile (bun.lockb without bun.lock) is present for a package manager. */
export class BinaryLockfileError extends LockfileError {
  override name = 'BinaryLockfileError';
}

const adapters: LockfileAdapter[] = [];

/** Later tasks append adapters here. Idempotent. */
export function registerAdapter(adapter: LockfileAdapter): void {
  if (!adapters.includes(adapter)) adapters.push(adapter);
}

/** Remove a registered adapter (tests use it to stand in for one). */
export function unregisterAdapter(adapter: LockfileAdapter): void {
  const i = adapters.indexOf(adapter);
  if (i >= 0) adapters.splice(i, 1);
}

export function registeredAdapters(): readonly LockfileAdapter[] {
  return [...adapters];
}

registerAdapter(npmAdapter);
registerAdapter(pnpmAdapter);
registerAdapter(yarnClassicAdapter);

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
  exists: (relPath: string) => Promise<boolean>,
): Promise<{ path: string; adapter: LockfileAdapter; content: string }[]> {
  const out: { path: string; adapter: LockfileAdapter; content: string }[] = [];
  // Bun reads bun.lockb when bun.lock is absent, so it is authoritative regardless of other lockfiles.
  if ((await exists('bun.lockb')) && !(await exists('bun.lock'))) {
    throw new BinaryLockfileError(
      'bun.lockb is a binary lockfile and cannot be read; run `bun install --save-text-lockfile` to produce bun.lock',
    );
  }
  for (const name of ORDER) {
    const content = await read(name);
    if (content === undefined) continue;
    // npm prefers shrinkwrap over package-lock when both exist.
    if (name === 'package-lock.json' && (await read('npm-shrinkwrap.json')) !== undefined) continue;
    const adapter = adapters.find((a) => a.filenames.includes(name) && (a.accepts?.(content) ?? true));
    if (!adapter) throw new LockfileError(`unsupported lockfile format: ${JSON.stringify(name)}`);
    out.push({ path: name, adapter, content });
  }
  if (out.length === 0) throw new NoLockfileError('no supported lockfile found');
  return out;
}
