#!/usr/bin/env node
/**
 * Entry of hook/scriptkitty.mjs, the self-contained CLI bundle the pre-commit hook runs (`npm run bundle:hook`,
 * Bun 1.4.4; dist-check rebuilds it and requires no diff). pre-commit runs it from its clone of this repository
 * (language: script), where dist/ does not exist and nothing is installed, so it cannot use bin/scriptkitty.js →
 * dist/cli.js. Same CLI, same arguments, yaml inlined, only Node builtins imported.
 *
 * Also the entry of the standalone release binaries (`npm run compile`, .github/workflows/release.yml): main() and
 * its exit code, nothing else.
 */
import { defaultIo, main } from '../../src/cli.js';

process.exitCode = await main(process.argv.slice(2), defaultIo());
