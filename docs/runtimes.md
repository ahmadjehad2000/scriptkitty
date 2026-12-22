# Runtimes and release binaries

scriptkitty runs on Node.js 20 or newer, on Bun 1.x and on Deno 2.x, and as a standalone binary that needs none of
them. Every way runs the same CLI with the same arguments and exit codes. Whichever you use, run scriptkitty
**before** any install: it reads the lockfile and the registry, and it never installs packages or runs their code.

> **The npm package is not published yet.** It will be published as `@ahmadjehad2000/scriptkitty`; the command it
> installs is still `scriptkitty`. The release binaries are on GitHub Releases, so the download commands below work.
> The `npm`/`npx`/`bun`/`deno` commands that fetch the package work only after it is published. Until then, use a
> binary or run from source as the [README](../README.md#quickstart) shows.

| Way | Needs | Use it for |
|---|---|---|
| [Node.js](#nodejs) | Node.js 20+ | projects that already pin dev dependencies with npm |
| [Bun](#bun) | Bun 1.x | Bun projects |
| [Deno](#deno) | Deno 2.x | Deno projects, or a run with least privilege |
| [Release binary](#release-binaries) | nothing | CI images without Node, the [GitLab template](gitlab.md), and `approve` for [pre-commit users](#pre-commit-users-approving-a-package) |

CI on every push covers each way: `ci.yml` runs the unit suite on Node 22 and 24 on Linux and Windows, and only a
`--version` smoke test on Node 20 (the test runner needs Node 22), and `runtimes.yml`. In
`runtimes.yml`, the unit suite runs on the Bun runtime. Then the CLI on Bun, the compiled linux-x64 binary, and
the CLI on Deno with the flags below must each report what Node reports for the same fixture.

## Node.js

Install scriptkitty as an exact-pinned dev dependency, so your lockfile fixes the version you run. That is for
your own machine. In CI on a pull request, that copy comes from the pull request's own lockfile and needs an
install first, so the pull request would pick its checker: use the [Action](github-action.md), the
[GitLab template](gitlab.md) or a [verified binary](#verifying-a-binary).

```sh
npm install --save-dev --save-exact --ignore-scripts @ahmadjehad2000/scriptkitty@0.1.2
npx --no -- scriptkitty check
```

The package is scoped, but its command is `scriptkitty`. `npx --no` runs the installed copy and never downloads one.

For a one-off run without installing, pin the exact version:

```sh
npx --yes @ahmadjehad2000/scriptkitty@0.1.2 check
```

Never leave the version out: a floating `npx` downloads and runs whatever version is latest.

## Bun

When Bun starts, it reads `.env` and `bunfig.toml` from the current directory. A `bunfig.toml` can `preload` any
script, so in a checkout you are reviewing, plain `bun`, `bun run` or `bunx` would run code from that checkout
before scriptkitty starts. Turn both off:

```sh
bun add --dev --exact @ahmadjehad2000/scriptkitty@0.1.2
bun --no-env-file --config=/dev/null node_modules/@ahmadjehad2000/scriptkitty/bin/scriptkitty.js check
```

`--config=/dev/null` replaces the checkout's `bunfig.toml` with an empty configuration. On Windows, point
`--config` at an empty file. The [release binaries](#release-binaries) are built so they never read `.env`,
`bunfig.toml`, `tsconfig.json` or `package.json` at startup, so they need neither flag.

## Deno

Deno runs scriptkitty from npm with only the permissions it needs. Never use `-A`:

```sh
deno run --no-config --no-prompt \
  --allow-read --allow-env --allow-sys=homedir --allow-run=git --allow-net=registry.npmjs.org \
  npm:@ahmadjehad2000/scriptkitty@0.1.2/scriptkitty check
```

The `/scriptkitty` after the version names the package's command explicitly (`npm:<package>@<version>/<command>`).

| Flag | Why scriptkitty needs it | Without it |
|---|---|---|
| `--no-config` | Deno ignores the checkout's `deno.json`, `deno.lock` and project `.npmrc`. Without it, the checkout's `.npmrc` decides which registry Deno downloads scriptkitty itself from, and a checkout `deno.json` with `"nodeModulesDir": "manual"` makes `deno run npm:@ahmadjehad2000/scriptkitty` run the checkout's `node_modules` copy: code the pull request controls (verified with Deno 2.9.9). It does not change what scriptkitty reads: scriptkitty still reads the project's `.npmrc` itself. | Deno takes its own settings, and possibly scriptkitty itself, from the checkout. |
| `--no-prompt` | A missing permission fails at once instead of asking. | Deno asks on a terminal. |
| `--allow-read` | Lockfiles, `package.json`, `.npmrc`, approvals, `~/.npmrc`, the cache. | Exit 2: "cannot read the user npm config". |
| `--allow-env` | `.npmrc` names the variables that hold registry tokens, and the npm, Yarn and Bun environment settings change the registry. | Exit 1, Deno's `NotCapable` error. |
| `--allow-sys=homedir` | The default cache directory, `~/.cache/scriptkitty`. | Exit 2: "Requires sys access to homedir". |
| `--allow-run=git` | Only with `--base`: `git` reads the base commit, its approvals and the list of tracked lockfiles. A `check` without `--base` never starts git. No other program is ever started. | With `--base`: exit 2, "Requires run access to git". Without `--base`: no difference. |
| `--allow-net=<hosts>` | Every registry and tarball host your lockfiles use: `registry.npmjs.org`, `registry.yarnpkg.com` for Yarn, `npm.jsr.io` for JSR, your private registry. | Each package on a host you did not list is `INCOMPLETE`, and under `--fail-on` the run exits 3. It never passes silently. |

These flags were checked with Deno 2.9.9: with all of them, the findings are identical to Node's. Removing any one
of them fails as the table says.

Writing needs one more flag:

- `init`, `approve` and `revoke` write `scriptkitty.lock.json`: add `--allow-write=.` and run from the project root.
- `check` writes only its cache. Without write permission it skips the cache and still reports. To keep the cache,
  for example for `--offline` runs, add `--allow-write="$HOME/.cache/scriptkitty"`.
- `check --output <file>` writes that file. Use a shell redirect instead, or allow that one path.

New versions on npm are held back by Deno's minimum dependency age (24 hours by default). Pin the version, as
above, to run exactly the one you reviewed.

## Release binaries

Each GitHub release has five standalone binaries, built with `bun build --compile` from the tagged commit:

| File | Platform |
|---|---|
| `scriptkitty-linux-x64` | Linux x64 (glibc) |
| `scriptkitty-linux-arm64` | Linux arm64 (glibc) |
| `scriptkitty-darwin-x64` | macOS Intel |
| `scriptkitty-darwin-arm64` | macOS Apple silicon |
| `scriptkitty-windows-x64.exe` | Windows x64 |

`SHA256SUMS` lists their SHA-256 digests. Every binary and `SHA256SUMS` has a
[build provenance attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations).
It records that `.github/workflows/release.yml` in this repository built the file from the tag. The workflow
compiles each binary from the official Bun 1.4.4 release archive for that platform, checked against a pinned
SHA-256.

### Verifying a binary

Verify a binary before you run it. You need the [GitHub CLI](https://cli.github.com/):

```sh
v=0.1.2
gh release download "v$v" --repo ahmadjehad2000/scriptkitty --pattern scriptkitty-linux-x64 --pattern SHA256SUMS
gh attestation verify scriptkitty-linux-x64 --repo ahmadjehad2000/scriptkitty \
  --signer-workflow ahmadjehad2000/scriptkitty/.github/workflows/release.yml --source-ref "refs/tags/v$v"
sha256sum --ignore-missing -c SHA256SUMS
chmod +x scriptkitty-linux-x64
./scriptkitty-linux-x64 --version
```

- `gh attestation verify` checks the binary itself. `--signer-workflow` and `--source-ref` also require that the
  release workflow built it from that tag.
- `sha256sum -c` checks the binary against `SHA256SUMS`. That adds something only when `SHA256SUMS` itself is
  verified: run `gh attestation verify SHA256SUMS --repo ahmadjehad2000/scriptkitty` too, or compare with a digest
  you already trust.
- On macOS, use `shasum -a 256 --ignore-missing -c SHA256SUMS`. On Windows, compare
  `(Get-FileHash scriptkitty-windows-x64.exe).Hash` with the line in `SHA256SUMS` (case does not matter).

To pin a binary in CI, record its digest from a verified `SHA256SUMS`, and check the download against that digest
on every run. The [GitLab template](gitlab.md#getting-scriptkitty_sha256) does exactly this with
`SCRIPTKITTY_SHA256`.

## pre-commit users: approving a package

The [pre-commit hook](pre-commit.md) runs `check`, but it has no `approve`. pre-commit installs no `scriptkitty`
command you could run, and a floating `npx scriptkitty approve` would download and run whatever version is latest.
Use a release binary you verified as above, from the same release as your hook's `rev`:

```sh
./scriptkitty-linux-x64 explain <pkg>                          # review the install scripts and launched files
./scriptkitty-linux-x64 approve <pkg> --note "reviewed setup.js"
git add scriptkitty.lock.json
```

Run it from the repository root. `approve` contacts the registry, so it also warms the cache that the offline hook
reads.
