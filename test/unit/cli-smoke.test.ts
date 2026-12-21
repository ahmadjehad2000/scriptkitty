import { describe, expect, it } from 'vitest';
import { main, type Io } from '../../src/cli.js';

function makeIo() {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    cwd: '/tmp',
    env: {},
  };
  return { io, out, err };
}

describe('cli smoke', () => {
  it('prints the version and exits 0', async () => {
    const { io, out } = makeIo();
    expect(await main(['--version'], io)).toBe(0);
    expect(out.join('')).toBe('0.1.1\n');
  });

  it('rejects an unknown command with exit 2', async () => {
    const { io, err } = makeIo();
    expect(await main(['bogus'], io)).toBe(2);
    expect(err.join('')).toContain('unknown command');
  });
});
