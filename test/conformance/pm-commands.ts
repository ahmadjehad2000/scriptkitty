/**
 * The real package managers the conformance run (test/conformance/run.ts) drives, keyed `<pm>@<major>`. Each
 * entry says how CI installs it (`setup`, mirrored in .github/workflows/conformance.yml), how to generate a
 * lockfile without installing anything (`lockOnly`), and how a scenario's workspaces and approvals are written
 * in that package manager's own config. A scenario it cannot express is listed in `skip` with the reason, which
 * the run reports (R80: never a silent skip).
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PmId } from '../../src/core/model.js';
import type { ScenarioName } from '../scenarios.js';

/** Files of a project, keyed by posix relative path. */
export type Files = Record<string, string>;
export type Json = Record<string, unknown>;

/** The repository root: the first directory upwards holding a package.json (also from the compiled copy in build/). */
function repoRoot(): string {
  let d = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(d, 'package.json'))) {
    const up = dirname(d);
    if (up === d) throw new Error('conformance: repository root not found');
    d = up;
  }
  return d;
}
export const ROOT = repoRoot();

const YARN1 = join(ROOT, 'node_modules', 'yarn', 'bin', 'yarn.js');
const YARN4 = join(ROOT, 'node_modules', '@yarnpkg', 'cli-dist', 'bin', 'yarn.js');

export interface PmCommand {
  /** The scriptkitty adapter that reads its lockfile; goldens live in test/conformance/golden/<pm>/. */
  pm: PmId;
  /** Exact version the run asserts (`<bin> --version`) and CI installs. */
  version: string;
  /** Shell commands CI runs to put this version on PATH (empty: a repo devDependency or a workflow step). */
  setup: string[];
  /** The executable and its leading arguments. */
  bin: string[];
  /** Commands (after `bin`) that write the lockfile from package.json without running any package code. */
  lockOnly: (registry: string) => string[][];
  /** Flags of `lockOnly` that `<bin> <command> --help` does not list (npm-style config options, documented elsewhere). */
  helpExempt?: string[];
  /** Extra environment for `lockOnly` (on top of the isolated one). */
  env?: (registry: string) => Record<string, string>;
  lockfile: string;
  /** Write the workspace member list where this package manager reads it. */
  workspaces: (files: Files, root: Json, dirs: string[]) => void;
  /** Approve these packages' install scripts in this package manager's own config. */
  approve: (files: Files, root: Json, names: string[]) => void;
  /** Serve git dependencies with `git daemon` on 127.0.0.1 instead of git+file:// URLs. */
  gitDaemon?: boolean;
  /** Scenarios this package manager cannot express, with the reason (reported, never silent). */
  skip?: Partial<Record<ScenarioName, string>>;
  /**
   * Scenarios where scriptkitty's findings on this package manager's real lockfile differ from `expected`, as
   * found and reported (not decided here). They still run and still fail the run; this only records why there
   * is no golden.
   */
  divergent?: Partial<Record<ScenarioName, string>>;
}

const pkgJsonWorkspaces = (_files: Files, root: Json, dirs: string[]): void => {
  root['workspaces'] = dirs;
};

const pnpmWorkspaceYaml = (files: Files, dirs: string[], extra = ''): void => {
  const pkgs = dirs.length === 0 ? '' : `packages:\n${dirs.map((d) => `  - '${d}'\n`).join('')}`;
  files['pnpm-workspace.yaml'] = `${files['pnpm-workspace.yaml'] ?? ''}${pkgs}${extra}`;
};

const npm = (version: string, extra: string[] = []): PmCommand => ({
  pm: 'npm',
  version,
  setup: [`npm i -g npm@${version} --ignore-scripts`],
  bin: ['npm'],
  lockOnly: (r) => [['install', '--package-lock-only', '--ignore-scripts', '--registry', r, ...extra]],
  helpExempt: ['--registry'], // `npm help config`
  lockfile: 'package-lock.json',
  workspaces: pkgJsonWorkspaces,
  // package.json#allowScripts (what `npm approve-scripts` writes; src/approvals/npm.ts)
  approve: (_f, root, names) => {
    root['allowScripts'] = Object.fromEntries(names.map((n) => [n, true]));
  },
});

const pnpm = (version: string, approve: PmCommand['approve']): PmCommand => ({
  pm: 'pnpm',
  version,
  setup: [`npm i -g pnpm@${version} --ignore-scripts`],
  bin: ['pnpm'],
  lockOnly: (r) => [['install', '--lockfile-only', '--ignore-scripts', '--registry', r]],
  helpExempt: ['--registry'], // pnpm reads npm config options
  lockfile: 'pnpm-lock.yaml',
  workspaces: (files, _root, dirs) => pnpmWorkspaceYaml(files, dirs),
  approve,
});

/** pnpm 9 and 10: package.json#pnpm.onlyBuiltDependencies. */
const pnpmOnlyBuilt: PmCommand['approve'] = (_f, root, names) => {
  root['pnpm'] = { onlyBuiltDependencies: names };
};
/** pnpm 11 removed onlyBuiltDependencies: pnpm-workspace.yaml `allowBuilds`. */
const pnpmAllowBuilds: PmCommand['approve'] = (files, _root, names) => {
  pnpmWorkspaceYaml(files, [], `allowBuilds:\n${names.map((n) => `  '${n}': true\n`).join('')}`);
};

export const PM_COMMANDS: Record<string, PmCommand> = {
  'npm@10': npm('10.9.9'),
  'npm@11': npm('11.21.3'),
  // npm 12 fetches git dependencies only after an explicit opt-in (allow-git defaults to "none")
  'npm@12': npm('12.2.3', ['--allow-git=root']),
  'pnpm@9': pnpm('9.15.9', pnpmOnlyBuilt),
  'pnpm@10': pnpm('10.28.0', pnpmOnlyBuilt),
  'pnpm@11': pnpm('11.29.1', pnpmAllowBuilds),
  'yarn@1': {
    pm: 'yarn-classic',
    version: '1.22.22',
    setup: [], // devDependency yarn@1.22.22
    bin: [process.execPath, YARN1],
    // yarn 1 has no lockfile-only mode: it installs (scripts off) into the throwaway copy the run discards
    lockOnly: (r) => [['install', '--ignore-scripts', '--non-interactive', '--no-progress', '--registry', r]],
    lockfile: 'yarn.lock',
    workspaces: pkgJsonWorkspaces,
    // Yarn 1 has no approval mechanism (it runs every install script): nothing to write
    approve: () => undefined,
  },
  'yarn@4': {
    pm: 'yarn-berry',
    version: '4.19.0',
    setup: [], // devDependency @yarnpkg/cli-dist@4.19.0
    bin: [process.execPath, YARN4],
    lockOnly: () => [['install', '--mode=update-lockfile']],
    env: (r) => ({
      YARN_NPM_REGISTRY_SERVER: r.replace(/\/$/, ''),
      YARN_UNSAFE_HTTP_WHITELIST: '127.0.0.1',
      YARN_ENABLE_SCRIPTS: 'false',
      YARN_IGNORE_PATH: '1',
      YARN_ENABLE_TELEMETRY: '0',
      YARN_ENABLE_IMMUTABLE_INSTALLS: 'false',
      // Yarn 4 quarantines releases younger than its age gate; the fake registry publishes no times
      YARN_NPM_MINIMAL_AGE_GATE: '0',
      YARN_APPROVED_GIT_REPOSITORIES: 'git://127.0.0.1:*/**',
    }),
    // Yarn 4 refuses git+file:// URLs ("Invalid URL")
    gitDaemon: true,
    lockfile: 'yarn.lock',
    workspaces: pkgJsonWorkspaces,
    // a build is an explicit allow only with enableScripts false (src/approvals/yarn.ts)
    approve: (files, root, names) => {
      files['.yarnrc.yml'] = 'enableScripts: false\n';
      root['dependenciesMeta'] = Object.fromEntries(names.map((n) => [n, { built: true }]));
    },
  },
  'bun@1': {
    pm: 'bun',
    version: '1.4.4',
    setup: [], // official release zip, SHA-256 pinned in the workflow
    bin: ['bun'],
    lockOnly: () => [['install', '--lockfile-only']],
    env: (r) => ({ NPM_CONFIG_REGISTRY: r }),
    lockfile: 'bun.lock',
    workspaces: pkgJsonWorkspaces,
    approve: (_f, root, names) => {
      root['trustedDependencies'] = names;
    },
    divergent: {
      // bun.lock records no version for a git dependency ([ident, meta, commit]); the adapter reports the resolution
      // `git+file://…#<sha>` as the version, where the scenario expects the package.json version 1.0.0
      'git-dep': 'UNVERIFIABLE @kitty-fixture/git-new is reported with version "git+file://…/git-new.git#<sha>", expected "1.0.0"',
    },
  },
  'deno@2': {
    pm: 'deno',
    version: '2.9.9',
    setup: [], // official release zip, SHA-256 pinned in the workflow
    bin: ['deno'],
    lockOnly: () => [['install', '--lockfile-only']],
    env: (r) => ({ NPM_CONFIG_REGISTRY: r }),
    lockfile: 'deno.lock',
    workspaces: pkgJsonWorkspaces,
    approve: (files, _root, names) => {
      files['deno.json'] = `${JSON.stringify({ allowScripts: names.map((n) => `npm:${n}`) }, null, 2)}\n`;
    },
    skip: {
      // observed with 2.9.9: `Warning Not implemented scheme 'git+file'` (likewise 'git', 'git+https'); Deno leaves
      // the dependency out and installs nothing for it, so there is no lockfile entry to check
      'git-dep': 'Deno 2.9.9 does not implement git dependencies in package.json (it warns "Not implemented scheme" and skips them)',
    },
  },
};
