import { describe, expect, it } from 'vitest';
import { buildScenarioFixtures, readScenarioFixtures, SIDES, writeScenarioFixtures } from '../fixtures/regen.js';
import { SCENARIOS, type ScenarioName } from '../scenarios.js';

const NAMES = Object.keys(SCENARIOS) as ScenarioName[];
// Committed SRI values come from this platform's gzip output; tests take them from the live fake
// registry (see pointAtRegistry), so only their shape is compared here. A Windows checkout may
// have turned LF into CRLF.
const maskSri = (s: string): string => s.replace(/\r\n/g, '\n').replace(/"integrity": "sha512-[A-Za-z0-9+/]+={0,2}"/g, '"integrity": "<sri>"');

describe('npm scenario fixtures', () => {
  if (process.env['SCRIPTKITTY_REGEN'] === '1') {
    it('regenerates the committed fixtures', async () => {
      await writeScenarioFixtures();
    });
  }

  it('names only @kitty-fixture/* packages', () => {
    for (const s of Object.values(SCENARIOS)) {
      for (const d of [...s.base, ...s.head, ...s.registry]) expect(d.name).toMatch(/^@kitty-fixture\//);
    }
  });

  it.each(NAMES)('%s: committed fixtures match test/scenarios.ts', async (name) => {
    const built = await buildScenarioFixtures(name);
    for (const side of SIDES) {
      const onDisk = await readScenarioFixtures(name, side);
      expect(Object.keys(onDisk).sort()).toEqual(Object.keys(built[side]).sort());
      for (const [rel, text] of Object.entries(built[side])) expect(maskSri(onDisk[rel]!), `${side}/${rel}`).toBe(maskSri(text));
    }
  });
});
