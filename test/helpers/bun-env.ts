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
