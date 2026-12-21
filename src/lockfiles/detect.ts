import type { ReadFile } from '../util/fsread.js';
import { quoteClip } from '../util/lines.js';
import { LockfileError, NoLockfileError, type LockfileAdapter } from './types.js';
import { bunAdapter } from './bun.js';
import { denoAdapter } from './deno.js';
import { npmAdapter } from './npm.js';
import { pnpmAdapter } from './pnpm.js';
import { yarnBerryAdapter } from './yarn-berry.js';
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

/** Put the registry back to `list`, in its order (tests restore what they changed). */
export function restoreAdapters(list: readonly LockfileAdapter[]): void {
  adapters.splice(0, adapters.length, ...list);
}

export function registeredAdapters(): readonly LockfileAdapter[] {
  return [...adapters];
}

registerAdapter(npmAdapter);
registerAdapter(pnpmAdapter);
registerAdapter(yarnClassicAdapter);
registerAdapter(yarnBerryAdapter);
registerAdapter(bunAdapter);
registerAdapter(denoAdapter);

const ORDER = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'deno.lock',
] as const;

/**
 * R54: yarn.lock is read as Yarn Berry's format iff it has a top-level `__metadata` (adapter sniffs). A
 * package.json#packageManager naming `yarn@1.x` for a Berry lockfile, or `yarn@>=2` for a v1 lockfile, means
 * the Yarn that runs would read (or rewrite) the file differently: refused. An absent or unparsable
 * package.json, or a packageManager that is not `yarn@<major>...`, is not checked here.
 */
async function checkYarnFormat(read: ReadFile, adapter: LockfileAdapter): Promise<void> {
  if (adapter.pm !== 'yarn-classic' && adapter.pm !== 'yarn-berry') return;
  const text = await read('package.json');
  if (text === undefined) return;
  let doc: unknown;
  try {
    doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return;
  }
  const pm = typeof doc === 'object' && doc !== null ? (doc as { packageManager?: unknown }).packageManager : undefined;
  if (typeof pm !== 'string') return;
  const m = /^yarn@([0-9]+)(?:[.+]|$)/.exec(pm);
  if (m === null) return;
  if (Number(m[1]) >= 2 !== (adapter.pm === 'yarn-berry')) {
    throw new LockfileError(`yarn.lock: lockfile format does not match packageManager ${quoteClip(pm)}`);
  }
}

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
    await checkYarnFormat(read, adapter);
    out.push({ path: name, adapter, content });
  }
  if (out.length === 0) throw new NoLockfileError('no supported lockfile found');
  return out;
}
