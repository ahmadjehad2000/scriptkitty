import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** A scratch git repository whose install folders can be real git submodules (R78b tests). */
export interface SubmoduleRepo {
  dir: string;
  /** git in the repository (or in `cwd` under it), with a fixed identity and local file transport allowed. */
  git(args: string[], cwd?: string): string;
  put(files: Record<string, string>, root?: string): void;
  /** Commit everything staged or changed; the new commit. */
  commit(msg: string): string;
  /** Make `at` a real submodule cloned from a new repository holding `files` (staged, not committed). */
  addSubmodule(at: string, files: Record<string, string>): void;
  /** Commit `files` inside the submodule checkout at `at` and stage the bumped gitlink. */
  bumpSubmodule(at: string, files: Record<string, string>): void;
  /** Remove the submodule at `at` (staged). */
  removeSubmodule(at: string): void;
  close(): void;
}

const ID = ['-c', 'user.name=kitty-fixture', '-c', 'user.email=kitty-fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always'];

export function submoduleRepo(): SubmoduleRepo {
  const top = mkdtempSync(join(tmpdir(), 'kitty-submodule-'));
  const dir = join(top, 'main');
  mkdirSync(dir);
  let n = 0;
  const git = (args: string[], cwd = dir): string => execFileSync('git', [...ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (files: Record<string, string>, root = dir): void => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
  };
  git(['init', '-q']);
  return {
    dir,
    git,
    put,
    commit(msg) {
      git(['add', '-A']);
      git(['commit', '-q', '--allow-empty', '-m', msg]);
      return git(['rev-parse', 'HEAD']).trim();
    },
    addSubmodule(at, files) {
      const src = join(top, `src${n++}`);
      mkdirSync(src);
      git(['init', '-q'], src);
      put(files, src);
      git(['add', '-A'], src);
      git(['commit', '-q', '-m', 'sub'], src);
      git(['submodule', 'add', '-q', src, at]);
    },
    bumpSubmodule(at, files) {
      const sub = join(dir, at);
      put(files, sub);
      git(['add', '-A'], sub);
      git(['commit', '-q', '-m', 'bump'], sub);
      git(['add', at]);
    },
    removeSubmodule(at) {
      git(['rm', '-q', '-f', at]);
    },
    close() {
      rmSync(top, { recursive: true, force: true });
    },
  };
}
