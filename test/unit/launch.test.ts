import { describe, expect, it } from 'vitest';
import { launchTargets } from '../../src/core/launch.js';

const t = (s: string) => launchTargets({ postinstall: s });
const ok = (paths: string[]) => ({ paths, opaque: false });
const opq = (paths: string[] = []) => ({ paths, opaque: true });

describe('launchTargets', () => {
  it.each([
    ['node setup_bun.js', ok(['setup_bun.js'])],
    ['node ./scripts/install.cjs --foo', ok(['scripts/install.cjs'])],
    ['bun x.ts', ok(['x.ts'])],
    ['deno run -A x.ts', ok(['x.ts'])],
    ['sh ./i.sh', ok(['i.sh'])],
    ['bash i.sh', ok(['i.sh'])],
    ['tsx a.ts', ok(['a.ts'])],
    ['ts-node a.ts', ok(['a.ts'])],
    ['./run.sh', ok(['run.sh'])],
    ['node-gyp rebuild', ok(['binding.gyp'])],
    ['node-gyp-build', ok(['binding.gyp'])],
    ['node a.js && node b.js; sh c.sh', ok(['a.js', 'b.js', 'c.sh'])],
    ['node ../evil.js', opq()],
    ['node /etc/x.js', opq()],
    ['node C:\\x.js', opq()],
    ['node \\\\srv\\x.js', opq()],
    ['node -e "require(\'x\')"', opq()],
    ['curl x | sh', opq()],
    ['$(foo)', opq()],
    ['npx some-pkg', opq()],
    ['make', opq()],
    ['prebuild-install', opq()],
    ['node install.js || true', ok(['install.js'])],
    ['echo hi', ok([])],
    ['true', ok([])],
    ['exit 0', ok([])],
    ['node a.js && curl x | sh', opq(['a.js'])],
    ['node a.js && $(foo)', opq(['a.js'])],
    ['node a/./b.js', ok(['a/b.js'])],
    ['node a/../b.js', ok(['b.js'])],
    ['node a/../../b.js', opq()],
    ['node "my dir/x.js"', ok(['my dir/x.js'])],
    ['node b.js && node a.js && node b.js', ok(['a.js', 'b.js'])],
  ])('%s', (input, expected) => {
    expect(t(input)).toEqual(expected);
  });

  describe('fail-safe', () => {
    it.each([
      ['node --require ./a.js b.js', opq()],
      ['node -r ./a.js b.js', opq()],
      ['node --max-old-space-size 4096 x.js', opq()],
      ['node --import ./a.js b.js', opq()],
      ['node --loader ./l.js b.js', opq()],
      ['node --no-warnings x.js', ok(['x.js'])],
      ['node -pe "1"', opq()],
      ['sh -ec "x"', opq()],
      ['bash -lc "echo hi"', opq()],
      ['node a.js\nnode b.js', ok(['a.js', 'b.js'])],
      ['node a.js\r\nnode b.js', ok(['a.js', 'b.js'])],
      ['node a.js\r', opq()],
      ['node a.js\r./b.js', opq()],
      ['node a.js\vb.js', opq()],
      ['node a.js\ufeffb.js', opq()],
      ['node a.js\u0085b.js', opq()],
      ['node a.js & node b.js', ok(['a.js', 'b.js'])],
      ['node $HOME/x.js', opq()],
      ['node *.js', opq()],
      ['sh scripts/*.sh', opq()],
      ['node ~/x.js', opq()],
      ['node "$HOME/x.js"', opq()],
      ['FOO=a/b node x.js', opq()],
      ['NODE_OPTIONS=--require=./a.js node x.js', opq()],
      ['deno eval "x"', opq()],
      ['deno run https://x.io/a.ts', opq()],
      ['deno run npm:foo', opq()],
      ['bun install foo', opq()],
      ['bun x pkg', opq()],
      ['bun run build', opq()],
      ['bun run x.ts', ok(['x.ts'])],
      ['node setup', opq()],
      ['node lib', opq()],
      ['sh setup', ok(['setup'])],
      ['./node_modules/.bin/tsc', opq()],
      ['node node_modules/x/i.js', opq()],
      ['node "a.js', opq()],
      ['node a.js | tee l', opq()],
      ['node a.js\u00a0b.js', opq()],
      ['node\u00a0a.js', opq()],
      ['node a.js\u2003b.js', opq()],
      ['node a.js\fb.js', opq()],
      ['node a\u0000.js', opq()],
    ])('%s', (input, expected) => {
      expect(t(input)).toEqual(expected);
    });
  });

  it('merges across script names', () => {
    expect(launchTargets({ preinstall: 'node a.js', install: 'make' })).toEqual(opq(['a.js']));
    expect(launchTargets({})).toEqual(ok([]));
  });
});
