import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * The environment a real-Bun child process gets in tests: the test's own environment without anything Bun reads
 * as install config (`npm test` and CI set npm_config_*; a developer may have BUN_CONFIG_*, BUN_INSTALL*,
 * NODE_ENV or XDG_CONFIG_HOME set), so the result depends only on the files the test writes.
 */
export function isolatedEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(?:npm_config_|bun_config_|bun_install|xdg_config_home$|xdg_cache_home$|node_env$)/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * The Bun 1.4.4 executable on PATH (or in ~/.bun/bin), else undefined: only the pinned Bun reproduces the committed
 * bundles and the release binaries, so any other version (or none) skips, and CI (dist-check, runtimes) covers it.
 */
export function findPinnedBun(): string | undefined {
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const dirs = [...(process.env['PATH'] ?? '').split(delimiter), join(process.env['HOME'] ?? '', '.bun', 'bin')];
  for (const d of dirs) {
    const p = join(d, exe);
    if (d === '' || !existsSync(p)) continue;
    const v = spawnSync(p, ['--version'], { encoding: 'utf8' });
    return v.status === 0 && v.stdout.trim() === '1.4.4' ? p : undefined;
  }
  return undefined;
}
