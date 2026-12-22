<div align="center">

# 🐱 scriptkitty

**Your allowlist trusts the name. scriptkitty checks the code.**

A lockfile-only drift guard for install scripts.<br>
It never installs anything and never runs package code.

`npm` · `pnpm` · `Yarn 1` · `Yarn Berry` · `Bun` · `Deno` &nbsp;—&nbsp; MIT · one runtime dependency

</div>

---

## The gap

npm 12 and pnpm finally block dependency install scripts by default. 🎉
But an approval names a package, at most a version: `"esbuild": true`, or `"esbuild@0.25.1": true`.
It never says what the code is.

So when a package you already approved gets hijacked and ships this in a patch release:

```diff
  "scripts": {
+   "preinstall": "node setup_bun.js",
    "postinstall": "node install.js"
  }
```

…a name-only approval runs it. A version-pinned one asks you again, and all your review shows is a version string,
`@1.0.0` → `@1.0.1`.

That's the Shai-Hulud 2.0 playbook: backdoor a **legitimate** package, add a preinstall script, bump the patch
version. The real payload lived in the file the script launched, not in the script line.
[Sources and how other tools compare →](docs/why.md)

## The fix

scriptkitty pins every approval to a **SHA-256 of the install scripts *and* the files they launch**, read from the integrity-verified tarball.

Change one byte of `setup_bun.js` and the approval is void. A version bump with identical install code passes silently.

```text
🐱 412 deps · 6 run install scripts · 1 changed since approval (@kitty-fixture/hairball 1.0.0→1.0.1) · 0 new · 0 unverifiable
```

One line when all is well, loud when it isn't:

<p align="center">
  <img src="demo/scriptkitty.gif" width="840" alt="scriptkitty check is clean; after a bump of @kitty-fixture/fluffy from 1.0.0 to 1.0.1, which gains postinstall: node setup.js, scriptkitty check --base main reports HIGH CHANGED_APPROVED, and explain shows the script and the digest of setup.js">
</p>

<sub>A real run against a local fake registry, with synthetic packages. Nothing is installed. Reproduce it with [`demo/`](demo/demo.tape).</sub>

## What it flags on every PR

| Finding | Meaning |
|---|---|
| `CHANGED_APPROVED` | An approved package's install-time code changed |
| `NEW_SCRIPTED` | A new dependency brings an install script |
| `UNVERIFIABLE` | git / tarball / file / patched source, or a fetch scriptkitty can't vouch for |
| `PENDING` | Scripted package that nobody has reviewed yet |

It is **report-only by default**. Failing the build is opt-in with `--fail-on`.
All seven finding kinds, the options and the output formats are in [docs/usage.md](docs/usage.md).

## Quickstart

> ⚠️ **The npm package is not published yet.** It will be published as `@ahmadjehad2000/scriptkitty`; the command stays `scriptkitty`. Release binaries are on [GitHub Releases](https://github.com/ahmadjehad2000/scriptkitty/releases). Or run it from source:

```bash
git clone https://github.com/ahmadjehad2000/scriptkitty && cd scriptkitty
npm ci --ignore-scripts && npm run build
```

Then, in your project:

```bash
node /path/to/scriptkitty/bin/scriptkitty.js init        # adopt your existing approvals as pins
node /path/to/scriptkitty/bin/scriptkitty.js check --base origin/main --fail-on
node /path/to/scriptkitty/bin/scriptkitty.js approve @kitty-fixture/hairball --note "reviewed setup.js"
```

Download a release binary from GitHub Releases and verify it. After the npm package is published you can also
install it as an exact-pinned dev dependency. See [docs/runtimes.md](docs/runtimes.md).

It finds `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock` and `deno.lock` by itself. `init` imports
each package manager's own approvals ([which ones](docs/usage.md#package-managers)).

Pins live in one reviewable file, `scriptkitty.lock.json`. Guard it with CODEOWNERS.
Always pass `--base`. Without it, only pinned packages are checked for changes ([why](#threat_model)).

Other commands: `revoke`, `explain <pkg>` (shows the scripts, the launched files, and the digest vs the pin) and `--format json|sarif|gitlab`.

**Exit codes:** `0` ok · `1` policy failure · `2` usage/config error · `3` analysis incomplete under `--fail-on`

## In CI

- **GitHub:** a fork-safe [two-stage Action](docs/github-action.md). Require the `scriptkitty` status it posts.
- **GitLab:** an includable [CI template](docs/gitlab.md) with a Code Quality report.
- **Locally:** a [pre-commit hook](docs/pre-commit.md), plus husky and lefthook snippets.
- **Runtimes:** Node.js 20+, Bun, Deno with least privilege, or a standalone binary. See [docs/runtimes.md](docs/runtimes.md).

Run it **before** any install step.

## Built paranoid

- **Lockfiles are hostile input.** Every parser is strict and linear-time, and is differential-tested against the real package manager: Yarn 1.22, Yarn 4.19 and Bun 1.4 run in the test suite. When the two disagree, scriptkitty refuses instead of guessing.
- **It verifies what actually gets installed.** It checks the registry your package manager really uses and the lockfile integrity, and flags committed caches and redirected stores.
- **Minimal footprint.** One runtime dependency (`yaml`), no CLI framework, and a hand-written tar reader fuzzed against node-tar.

## THREAT_MODEL

**It catches**

> Changed or new install-time code is detected against a **pin** in `scriptkitty.lock.json` or against a **base** (`--base <ref>`, which every CI integration passes). Without either, only pinned digests are enforced. A package that only your package manager approves is then just info, and a new scripted dependency is just `PENDING`, so `--fail-on` still exits 0.

- A pinned package whose scripts or launched files changed, on every run.
- With `--base`: a new scripted dependency (even one your package manager's allowlist already names), or a package that your package manager approves whose install code differs from the base's.
- Tarballs that don't match the lockfile integrity. Those come out `INCOMPLETE` with a loud `error:` line, never trusted. An integrity counts only if every token in it is a plain lower-case `sha512`, `sha384`, `sha256` or `sha1` digest, at most one per algorithm, and every one of them must match. Anything else (another algorithm such as `sha224`, `?options`, an upper-case name, two digests for one algorithm) makes the entry `UNVERIFIABLE`, because the package manager may check a digest scriptkitty does not. So does an integrity without a `sha512` digest on an entry whose tarball URL the lockfile does not record (npm without `resolved`, and pnpm, Bun and Deno entries fetched from the configured registry), and no pin can change that. npm merges a stronger digest from that registry into such an integrity and checks that one, so pinning the weak integrity would bind nothing. For pnpm, Bun and Deno the rule is a precaution; Yarn 1 always records `resolved`, so it is not affected. The remedies are a version published with a `sha512` integrity, or a lockfile that records the tarball URL (npm: drop `omit-lockfile-registry-resolved`). Very old sha1-only packages come out `UNVERIFIABLE` that way.
- npm lockfile URLs npm would not fetch from the registry. npm installs a registry-shaped `resolved` on a git host (bitbucket.org, github.com `/tree/<ref>/…`, git.sr.ht, gist.github.com) as a git dependency and skips the integrity check, so scriptkitty reads it as git, like npm does. Any other `resolved` outside the registry npm is configured with (registry.npmjs.org, the configured registry for the package, or scriptkitty's `--registry`) is an `UNVERIFIABLE` tarball, and so is every npm lockfile URL when scriptkitty cannot read which registry npm rewrites it to (an `.npmrc` it cannot parse). Under `--base`, the base's npm config decides which registry counts, so a PR cannot add its own host. Likewise a pnpm `tarball` URL that pnpm fetches as a git-hosted package (and prepares by running its scripts) is never a registry entry.
- git, tarball, file and patched sources. They are `UNVERIFIABLE` until you pin the exact commit or integrity. An entry that cannot be pinned, such as the weak-integrity entries above, stays `UNVERIFIABLE`.
- Scripts too complex to map to the files they launch (`opaque`). These are flagged as "launched files unknown" and pinned to the whole tarball. They are never passed silently.
- With `--base`: committed caches, `node_modules` and Yarn unplugged files that the PR adds, changes or removes. These checks are drift-only: what the base already had is trusted. npm is exempt, because `npm ci` deletes `node_modules`.
- With `--base`: a PR that approves its own scripts in the package manager's allowlist. Only the base's approvals count.

**It does *not* catch**

- Code loaded *by* the launched file (`require('./lib/x')`) is not hashed. Neither is runtime code, or bundler and test plugins. This is not malware analysis.
- Install-time code the lockfile and the registry manifest don't mention, in an entry the base already had. npm's `hasInstallScript: false` and a manifest without scripts are trusted there, so a tarball whose own `package.json` disagrees slips through. With `--base`, entries the PR adds or changes are always downloaded. `--deep` downloads every tarball and closes this gap (Action input `deep`, GitLab `SCRIPTKITTY_DEEP`).
- Compromises that already existed when you ran `init`, because it inherits trust from your current approvals.
- Install steps that run *before* scriptkitty in your pipeline, and installs that are not frozen. Use `npm ci`, `--frozen-lockfile` or `--immutable`. Otherwise the package manager may re-resolve past the lockfile.
- A PR that edits both the lockfile **and** `scriptkitty.lock.json`. Use CODEOWNERS on the pin file. The PR comment, the MR note and the `scriptkitty` status say when the pin file changed, and a pin file with a duplicate key is refused.
- Your own project's and workspace members' lifecycle scripts (`postinstall` in your `package.json`). They are your code, in the PR diff.
- Yarn Berry's `yarnPath` release and plugins: vendored `.cjs` files that every `yarn` command runs. A PR can swap them. Put `.yarn/releases` and `.yarn/plugins` under CODEOWNERS.
- Lockfiles outside the root. Only the root's lockfiles are read, so a nested project installed by a later CI step passes. With `--base`, the CLI notes tracked lockfiles it skipped; run it once per project (`working-directory`).

**Trusting the result**

- **GitHub:** for fork PRs, only the stage 2 `scriptkitty` status is trustworthy. Stage 1 runs the PR's own copy of the workflow. [Why](docs/github-action.md#why-two-stages)
- **GitLab:** an MR pipeline runs the MR's own `.gitlab-ci.yml`, so the job result is not a tamper-proof gate. Enforce it with a pipeline execution policy. [Details](docs/gitlab.md#trust-model)
- **Bun and Deno:** they read config from the checkout at startup. The release binaries are built with all config autoloading off. Run Bun with `--no-env-file --config=/dev/null` and Deno with `--no-config`. [Details](docs/runtimes.md)

**Network use**

- It fetches package manifests from the registry your config names, and tarballs from the lockfile's URL (or the manifest's `dist.tarball` when the lockfile has none), following redirects. The CI integrations also call the GitHub or GitLab API to comment.
- The tarball URL comes from the lockfile, so a PR chooses which URL gets fetched. That request carries no credentials unless it goes to your registry. On a self-hosted runner that can reach internal hosts, that makes it a probe, and the error details land in the PR comment. See [SECURITY.md](SECURITY.md#known-limitations).
- It sends auth tokens only to the registry host they are configured for. It follows redirects by hand, so tokens never leave that origin.
- The only process it spawns is `git`, by absolute path from a `PATH` entry outside the checkout, never a `git` the checkout ships. `--offline` uses the local cache only and never touches the network.

## Status

Released on GitHub (binaries, `SHA256SUMS`, attestations): all six package managers, the GitHub Action, the GitLab template, the pre-commit hook, SARIF and Code Quality output, standalone binaries and the release workflow.
Next is the npm package with provenance; it is not published yet, and will be published as `@ahmadjehad2000/scriptkitty`. See [docs/release.md](docs/release.md).

---

<div align="center">
<sub>MIT · <a href="SECURITY.md">Security policy</a> · made by a cat who reads lockfiles so you don't have to 🐾</sub>
</div>
