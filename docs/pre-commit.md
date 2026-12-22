# Git hooks: pre-commit, husky, lefthook

scriptkitty can run before each commit that touches a lockfile or the pin file. It compares the working tree with
`HEAD` and blocks the commit when the change adds or changes install-time code that is not approved. The hook
works offline and never installs packages or runs package code.

Every variant below runs the same command:

```sh
scriptkitty check --base HEAD --offline --fail-on
```

- `--base HEAD` compares against the last commit. The working tree's lockfiles are the head, and the
  package-manager approvals in `HEAD` are the base approvals. Pins come from the working tree's
  `scriptkitty.lock.json`, as in every run, so an `approve` you have not committed yet already counts.
- `--fail-on` with no list means `changed,new,unverifiable`.
- `--offline` reads only the local cache and never touches the network, so the hook stays fast and works on a
  plane. See [The cache and exit code 3](#the-cache-and-exit-code-3).

## pre-commit

Add the hook to `.pre-commit-config.yaml`. Pin `rev` to a commit SHA, not a tag, because tags can move.
`pre-commit autoupdate --freeze` writes the SHA and keeps the tag as a comment:

```yaml
repos:
  - repo: https://github.com/ahmadjehad2000/scriptkitty
    rev: <40-hex commit sha>  # frozen: v0.1.3
    hooks:
      - id: scriptkitty
      - id: scriptkitty-warm-cache
```

Then run `pre-commit install`. `scriptkitty-warm-cache` runs only when you ask for it; see
[The cache and exit code 3](#the-cache-and-exit-code-3).

Requirements: git, and Node.js 20 or newer as `node` on the `PATH`. pre-commit does not install Node for this
hook; see [How the hook is packaged](#how-the-hook-is-packaged).

The hook runs only when a staged file matches:

```
(^|/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|deno\.lock|scriptkitty\.lock\.json)$
```

That covers these files at the root and in any subdirectory. `package.json` alone does not trigger it. The hook
does not take file names (`pass_filenames: false`). scriptkitty finds the lockfiles itself.

The hook runs from the repository root and checks the project there, with all of its workspaces, because they
share the root lockfile. A separate project in a subdirectory, with its own `package.json` and lockfile, still
triggers the hook but is not checked. For such a repository, run the command from that directory with husky or
lefthook (lefthook's `root:` option), and in CI.

pre-commit stashes unstaged changes before it runs hooks, so the working tree it checks is what you are about to
commit.

### Changing the arguments

pre-commit appends `args` after the hook's `--fail-on`. A first argument without a leading `-` becomes the
`--fail-on` list:

```yaml
      - id: scriptkitty
        args: [changed,new,pending]           # --fail-on changed,new,pending
```

Other `check` options can follow the list.

Run the hook by hand with `pre-commit run scriptkitty --all-files`.

## husky

This is for local hooks only. Do not run this copy in CI on pull requests: it comes from the pull request's own
lockfile, so the pull request would pick its checker. CI uses the [Action](github-action.md), the
[GitLab template](gitlab.md) or a [verified binary](runtimes.md#verifying-a-binary).

Install scriptkitty as an exact-pinned dev dependency, so the lockfile fixes the version the hook runs:
`npm install --save-dev --save-exact --ignore-scripts @ahmadjehad2000/scriptkitty@0.1.3`. The package is scoped,
but its command is `scriptkitty`. Then add this to `.husky/pre-commit`:

```sh
# scriptkitty: only when a lockfile or the pin file is staged
if git diff --cached --name-only | grep -Eq '(^|/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|deno\.lock|scriptkitty\.lock\.json)$'; then
  npx --no -- scriptkitty check --base HEAD --offline --fail-on
fi
```

`npx --no` runs the installed copy and never downloads one, so the hook cannot fall back to a floating version.

## lefthook

Install scriptkitty as an exact-pinned dev dependency, as for husky. Then add this to `lefthook.yml`:

```yaml
pre-commit:
  commands:
    scriptkitty:
      glob:
        - "{package-lock.json,npm-shrinkwrap.json,pnpm-lock.yaml,yarn.lock,bun.lock,deno.lock,scriptkitty.lock.json}"
        - "**/{package-lock.json,npm-shrinkwrap.json,pnpm-lock.yaml,yarn.lock,bun.lock,deno.lock,scriptkitty.lock.json}"
      run: npx --no -- scriptkitty check --base HEAD --offline --fail-on
```

The first pattern matches the root and the second matches subdirectories: in lefthook, `**/` does not match the
root. The snippet was tested with lefthook 2.3.3. Older versions may not accept a list under `glob`; use the first
pattern alone there.

husky and lefthook do not stash unstaged changes the way pre-commit does. scriptkitty reads the lockfiles as they
are in the working tree, including changes you have not staged.

## The cache and exit code 3

`--offline` uses only the local cache:

- `$XDG_CACHE_HOME/scriptkitty`, or
- `~/.cache/scriptkitty` when `XDG_CACHE_HOME` is not set.

A package whose install-time code is not in the cache cannot be analysed offline. Its result is `INCOMPLETE`, and
with `--fail-on` active, an incomplete analysis exits **3**. Every package in the lockfile that runs install
scripts is analysed, changed or not, and so is every entry the commit adds or changes, whatever its lockfile hint
says. So when the cache is cold, any commit that touches a lockfile with scripted or new packages fails with exit
3, even if nothing is wrong.

Warm the cache by running a check online once, after `npm install` or after pulling a lockfile change. Use the
same pinned copy of scriptkitty that the hook uses, never a floating `npx scriptkitty`:

- pre-commit: the `scriptkitty-warm-cache` hook runs the bundle from your pinned `rev`, online, in the manual stage
  only:

  ```sh
  pre-commit run --hook-stage manual scriptkitty-warm-cache
  ```

- husky and lefthook: the exact-pinned dev dependency:

  ```sh
  npx --no -- scriptkitty check --base HEAD
  ```

Both run with the hook's `--base HEAD`, so they cache what the hook reads. They report without `--fail-on` and
exit 0. The next offline run then reports the real result: exit 0, or exit 1
with the findings.

A lockfile with no scripted packages and no added or changed entries needs no cache. For entries `HEAD` already
had, lockfile hints such as npm's `hasInstallScript` show which packages need their tarball.

| Exit | Meaning | What to do |
|---|---|---|
| 0 | Nothing to block. | Nothing. |
| 1 | New or changed install-time code that is not approved, or code that cannot be verified. | Review it. If it is fine, run `scriptkitty approve <pkg>` and commit `scriptkitty.lock.json` with the lockfile. |
| 2 | Usage or configuration error. | Read the message. In a repository with no commits yet there is no `HEAD`; commit the first time with `SKIP=scriptkitty git commit` (pre-commit) or `git commit --no-verify`. |
| 3 | Incomplete analysis, usually a cold cache. | Warm the cache as shown above, then commit again. |

pre-commit installs no `scriptkitty` command for `approve`. Use a pinned, verified release binary, as described in
[pre-commit users: approving a package](runtimes.md#pre-commit-users-approving-a-package).

The hook is a local convenience. It is not a security boundary, because anyone can skip it with `--no-verify`.
Enforce the result in CI with the [GitHub Action](github-action.md) or the [GitLab template](gitlab.md).

## How the hook is packaged

The hook in [`.pre-commit-hooks.yaml`](../.pre-commit-hooks.yaml) is:

```yaml
- id: scriptkitty
  name: scriptkitty
  entry: hook/scriptkitty.mjs check --base HEAD --offline --fail-on
  language: script
  pass_filenames: false
  # plus a description and the files pattern above
```

- `hook/scriptkitty.mjs` is the whole CLI as one self-contained ES module. It inlines `yaml` and imports only
  Node builtins. It is committed with the executable bit and the shebang `#!/usr/bin/env node`.
- `npm run bundle:hook` builds it from `hook/src/main.ts` with Bun 1.4.4. The `dist-check` workflow rebuilds it
  with the same pinned Bun on every push and pull request, and fails if the committed file differs.
- `language: script` makes pre-commit run that file straight from its clone of this repository. pre-commit runs no
  `npm install`, no `npm pack` and no build step, so no install script can run while it sets up the hook.
- The manual hook `scriptkitty-warm-cache` runs the same file with `check` and nothing else: online, without
  `--fail-on`, always (it does not wait for a lockfile to be staged), and only when asked with
  `--hook-stage manual`. It fetches registry tarballs to read their install scripts and never installs them.

The trade-off: pre-commit does not manage Node for this hook. The hook uses whatever `node` is on the `PATH`, and
that must be version 20 or newer. pre-commit refuses `language_version` and `additional_dependencies` on a hook that
installs no environment, so neither can be set. On Windows, pre-commit reads the shebang itself and starts `node`
from the `PATH`. (pre-commit 4 calls this language `unsupported_script` and still reads `script`.)

Why not `language: node`? pre-commit installs a node hook with `npm install -g git+file://<clone>`.

- In global mode npm ignores the repository's `.npmrc`, including its `ignore-scripts=true`.
- npm passes the global flag on to the nested `npm install` it runs to prepare a git dependency.
- So the dependencies' install scripts would run on your machine. A test with pre-commit 4.7.0 and npm 10.9.9
  showed this: a dependency's `preinstall` ran twice, despite `ignore-scripts=true` in the hook repository.
- Also, `dist/` is not in git, and the `scriptkitty` bin needs it.

The npm package is unchanged: `bin/scriptkitty.js` runs `dist/cli.js`, and `hook/` is not published.
