import * as fc from 'fast-check';
import { describe, it } from 'vitest';
import { loadRegistryConfig } from '../../src/registry/config.js';

describe('registry config fuzz', () => {
  it('never throws on arbitrary npmrc / yarnrc text', async () => {
    await fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 3 }), fc.string(), fc.webUrl(), (npmrc, yarnrc, url) => {
        const c = loadRegistryConfig({ files: { npmrc, yarnrc }, env: {} });
        c.registryFor('@a/b');
        c.registryFor('b');
        c.authHeaderFor(url);
        c.authHeaderFor('garbage');
      }),
      { numRuns: 300 },
    );
  });

  it('never throws on npmrc-shaped lines', async () => {
    const line = fc.tuple(fc.constantFrom('//h.example/', '//h.example:1/p/', '@s:', ''), fc.constantFrom('registry', '_authToken', '_auth', 'username', '_password', ':_authToken'), fc.string()).map(([a, b, c]) => `${a}${b}=${c}`);
    await fc.assert(
      fc.property(fc.array(line, { maxLength: 8 }), (lines) => {
        const c = loadRegistryConfig({ files: { npmrc: [lines.join('\n')] }, env: {} });
        c.authHeaderFor('https://h.example/p/x');
        c.registryFor('@s/x');
      }),
      { numRuns: 300 },
    );
  });
});
