import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { regenEnv } from '../fixtures/bun/regen.js';
import { isolatedEnv } from '../helpers/bun-env.js';

describe('isolatedEnv (the real-Bun children of the tests and the fixture regen)', () => {
  it('drops every variable Bun reads as install config, keeps the rest', () => {
    const keys = ['npm_config_registry', 'NPM_CONFIG_CACHE', 'BUN_CONFIG_REGISTRY', 'bun_config_no_verify', 'BUN_INSTALL', 'BUN_INSTALL_CACHE_DIR', 'NODE_ENV', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME'];
    const saved = keys.map((k) => [k, process.env[k]] as const);
    try {
      for (const k of keys) process.env[k] = 'fake-token-x';
      process.env['KITTY_KEEP'] = '1';
      const env = isolatedEnv();
      for (const k of keys) expect(env[k], k).toBeUndefined();
      expect(env['KITTY_KEEP']).toBe('1');
      expect(env['PATH']).toBe(process.env['PATH']);
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      delete process.env['KITTY_KEEP'];
    }
  });

  it('m3: the fixture regen runs Bun without the npm/Bun config of the calling environment, in its own HOME', () => {
    const saved = process.env['npm_config_registry'];
    try {
      process.env['npm_config_registry'] = 'https://elsewhere.invalid/';
      const env = regenEnv('/kitty-fixture/dir', 'http://127.0.0.1:1');
      expect(env['npm_config_registry']).toBeUndefined();
      expect(env['HOME']).toBe('/kitty-fixture/dir');
      // Bun on Windows takes its home (~/.npmrc, ~/.bunfig.toml) from USERPROFILE, not HOME.
      expect(env['USERPROFILE']).toBe('/kitty-fixture/dir');
      // A native path: join uses backslashes on Windows.
      expect(env['BUN_INSTALL_CACHE_DIR']).toBe(join('/kitty-fixture/dir', '.cache'));
    } finally {
      if (saved === undefined) delete process.env['npm_config_registry'];
      else process.env['npm_config_registry'] = saved;
    }
  });
});
