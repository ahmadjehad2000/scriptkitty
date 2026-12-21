import { defineConfig } from 'vitest/config';

// Many tests drive real git (init, commit, submodules) and the CLI against it. Spawning a process on Windows is
// several times slower than on Linux, so those tests run for seconds there; the default 5 s guard is kept elsewhere.
const slowSpawn = process.platform === 'win32';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    ...(slowSpawn ? { testTimeout: 30_000, hookTimeout: 60_000 } : {}),
  },
});
