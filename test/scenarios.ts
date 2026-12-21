/**
 * Base/head scenarios shared by the engine tests (Task 11, hand-built npm fixtures under
 * test/fixtures/npm/<scenario>/) and the real package-manager conformance run (Task 19).
 * Package names only under `@kitty-fixture/*`.
 */
import type { Finding } from '../src/core/model.js';
import type { FakePkg } from './fake-registry/server.js';

/** One dependency declared in a package.json. */
export interface Dep {
  name: string;
  /** Exact registry version; for a git dependency, the version in its package.json. */
  version: string;
  /** Workspace directory (key of `Scenario.workspaces`) that declares it; default the root package.json. */
  workspace?: string;
  /** Git dependency at this 40-hex commit (synthetic repository URL), instead of the registry. */
  gitCommit?: string;
}

export interface WorkspaceMember {
  /** Install scripts in the member's own package.json (workspaces are never flagged). */
  scripts?: Record<string, string>;
}

export interface Scenario {
  registry: FakePkg[];
  /** Workspace members, keyed by directory name under `packages/`; same on both sides. */
  workspaces?: Record<string, WorkspaceMember>;
  base: Dep[];
  head: Dep[];
  /** `name@version` of base entries pinned in `scriptkitty.lock.json` (on both sides). */
  pins?: string[];
  /** Names approved in the package manager's own config (npm: package.json#allowScripts), per side. */
  allowScripts?: { base?: string[]; head?: string[] };
  expected: Pick<Finding, 'kind' | 'name' | 'version'>[];
}

export type ScenarioName =
  | 'bump-adds-postinstall'
  | 'approved-script-changed'
  | 'approved-launched-file-changed'
  | 'bump-no-change'
  | 'git-dep'
  | 'workspaces'
  | 'multiple-versions'
  | 'unapproved-script-changed'
  | 'self-approved-in-pr';

const S = '@kitty-fixture/';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

export const SCENARIOS: Record<ScenarioName, Scenario> = {
  'bump-adds-postinstall': {
    registry: [
      { name: `${S}adds-script`, version: '1.0.0', files: { 'index.js': 'module.exports = 1;\n' } },
      {
        name: `${S}adds-script`,
        version: '1.1.0',
        scripts: { postinstall: 'node install.js' },
        files: { 'index.js': 'module.exports = 1;\n', 'install.js': 'console.log("hello");\n' },
      },
    ],
    base: [{ name: `${S}adds-script`, version: '1.0.0' }],
    head: [{ name: `${S}adds-script`, version: '1.1.0' }],
    expected: [{ kind: 'NEW_SCRIPTED', name: `${S}adds-script`, version: '1.1.0' }],
  },

  'approved-script-changed': {
    registry: [
      {
        name: `${S}script-changed`,
        version: '1.0.0',
        scripts: { postinstall: 'node install.js' },
        files: { 'install.js': 'console.log("build");\n' },
      },
      {
        name: `${S}script-changed`,
        version: '1.1.0',
        scripts: { postinstall: 'node install.js && node fetch.js' },
        files: { 'install.js': 'console.log("build");\n', 'fetch.js': 'console.log("fetch");\n' },
      },
    ],
    base: [{ name: `${S}script-changed`, version: '1.0.0' }],
    head: [{ name: `${S}script-changed`, version: '1.1.0' }],
    pins: [`${S}script-changed@1.0.0`],
    expected: [{ kind: 'CHANGED_APPROVED', name: `${S}script-changed`, version: '1.1.0' }],
  },

  // Shai-Hulud 2.0: the script text is identical, only the launched file changed.
  'approved-launched-file-changed': {
    registry: [
      {
        name: `${S}shai-hulud`,
        version: '1.0.0',
        scripts: { preinstall: 'node setup_bun.js' },
        files: { 'setup_bun.js': 'console.log("setting up");\n' },
      },
      {
        name: `${S}shai-hulud`,
        version: '1.0.1',
        scripts: { preinstall: 'node setup_bun.js' },
        files: { 'setup_bun.js': 'console.log("setting up"); /* changed payload */\n' },
      },
    ],
    base: [{ name: `${S}shai-hulud`, version: '1.0.0' }],
    head: [{ name: `${S}shai-hulud`, version: '1.0.1' }],
    pins: [`${S}shai-hulud@1.0.0`],
    expected: [{ kind: 'CHANGED_APPROVED', name: `${S}shai-hulud`, version: '1.0.1' }],
  },

  // Version bumps with identical install code (and a script-less bump) stay silent.
  'bump-no-change': {
    registry: [
      {
        name: `${S}no-change`,
        version: '1.0.0',
        scripts: { postinstall: 'node install.js' },
        files: { 'install.js': 'console.log("build");\n', 'index.js': 'module.exports = 1;\n' },
      },
      {
        name: `${S}no-change`,
        version: '1.0.1',
        scripts: { postinstall: 'node install.js' },
        files: { 'install.js': 'console.log("build");\n', 'index.js': 'module.exports = 2;\n' },
      },
      { name: `${S}plain`, version: '1.0.0', files: { 'index.js': 'module.exports = 1;\n' } },
      { name: `${S}plain`, version: '1.0.1', files: { 'index.js': 'module.exports = 2;\n' } },
    ],
    base: [
      { name: `${S}no-change`, version: '1.0.0' },
      { name: `${S}plain`, version: '1.0.0' },
    ],
    head: [
      { name: `${S}no-change`, version: '1.0.1' },
      { name: `${S}plain`, version: '1.0.1' },
    ],
    pins: [`${S}no-change@1.0.0`],
    expected: [],
  },

  // A source-pinned git dependency is silent; a new one cannot be fingerprinted.
  'git-dep': {
    registry: [],
    base: [{ name: `${S}git-pinned`, version: '1.0.0', gitCommit: SHA_A }],
    head: [
      { name: `${S}git-pinned`, version: '1.0.0', gitCommit: SHA_A },
      { name: `${S}git-new`, version: '1.0.0', gitCommit: SHA_B },
    ],
    pins: [`${S}git-pinned@1.0.0`],
    expected: [{ kind: 'UNVERIFIABLE', name: `${S}git-new`, version: '1.0.0' }],
  },

  // Workspace members (even with their own postinstall) are not flagged; their deps are.
  workspaces: {
    registry: [
      { name: `${S}ws-dep`, version: '1.0.0', files: { 'index.js': 'module.exports = 1;\n' } },
      {
        name: `${S}ws-native`,
        version: '1.0.0',
        scripts: { install: 'node build.js' },
        files: { 'build.js': 'console.log("compile");\n' },
      },
    ],
    workspaces: { app: {}, lib: { scripts: { postinstall: 'node prepare.js' } } },
    base: [{ name: `${S}ws-dep`, version: '1.0.0', workspace: 'app' }],
    head: [
      { name: `${S}ws-dep`, version: '1.0.0', workspace: 'app' },
      { name: `${S}ws-native`, version: '1.0.0', workspace: 'lib' },
    ],
    expected: [{ kind: 'NEW_SCRIPTED', name: `${S}ws-native`, version: '1.0.0' }],
  },

  // Review Focus 1: same name, two versions (hoisted + nested); only the one that gains a script is flagged.
  'multiple-versions': {
    registry: [
      {
        name: `${S}multi`,
        version: '1.0.0',
        scripts: { postinstall: 'node install.js' },
        files: { 'install.js': 'console.log("v1");\n' },
      },
      { name: `${S}multi`, version: '2.0.0', files: { 'index.js': 'module.exports = 2;\n' } },
      {
        name: `${S}multi`,
        version: '2.0.1',
        scripts: { postinstall: 'node install.js' },
        files: { 'index.js': 'module.exports = 2;\n', 'install.js': 'console.log("v2");\n' },
      },
    ],
    workspaces: { a: {}, b: {} },
    base: [
      { name: `${S}multi`, version: '1.0.0', workspace: 'a' },
      { name: `${S}multi`, version: '2.0.0', workspace: 'b' },
    ],
    head: [
      { name: `${S}multi`, version: '1.0.0', workspace: 'a' },
      { name: `${S}multi`, version: '2.0.1', workspace: 'b' },
    ],
    pins: [`${S}multi@1.0.0`],
    expected: [{ kind: 'CHANGED_APPROVED', name: `${S}multi`, version: '2.0.1' }],
  },

  // R31: never approved, already scripted in base, install code changed → NEW_SCRIPTED, not PENDING.
  'unapproved-script-changed': {
    registry: [
      {
        name: `${S}drifted`,
        version: '1.0.0',
        scripts: { postinstall: 'node install.js' },
        files: { 'install.js': 'console.log("v1");\n' },
      },
      {
        name: `${S}drifted`,
        version: '1.0.1',
        scripts: { postinstall: 'node install.js' },
        files: { 'install.js': 'console.log("v1"); /* changed */\n' },
      },
    ],
    base: [{ name: `${S}drifted`, version: '1.0.0' }],
    head: [{ name: `${S}drifted`, version: '1.0.1' }],
    expected: [{ kind: 'NEW_SCRIPTED', name: `${S}drifted`, version: '1.0.1' }],
  },

  // R36: a PR cannot approve its own new install script through the package manager's config;
  // only approvals already present in the base count.
  'self-approved-in-pr': {
    registry: [
      {
        name: `${S}self-approved`,
        version: '1.0.0',
        scripts: { postinstall: 'node x.js' },
        files: { 'x.js': 'console.log("x");\n' },
      },
    ],
    base: [],
    head: [{ name: `${S}self-approved`, version: '1.0.0' }],
    allowScripts: { head: [`${S}self-approved`] },
    expected: [{ kind: 'NEW_SCRIPTED', name: `${S}self-approved`, version: '1.0.0' }],
  },
};
