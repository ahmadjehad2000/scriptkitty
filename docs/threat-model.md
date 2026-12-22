# Threat model

The short version is in the [README](../README.md#threat_model). This is the full list.

## It catches

> Changed or new install-time code is detected against a **pin** in `scriptkitty.lock.json` or against a **base** (`--base <ref>`, which every CI integration passes). Without either, only pinned digests are enforced. A package that only your package manager approves is then just info, and a new scripted dependency is just `PENDING`, so `--fail-on` still exits 0.

- A pinned package whose scripts or launched files changed, on every run.
- With `--base`: a new scripted dependency (even one your package manager's allowlist already names), or a package that your package manager approves whose install code differs from the base's.
- Tarballs that don't match the lockfile integrity. Those come out `INCOMPLETE` with a loud `error:` line, never trusted. An integrity counts only if every token in it is a plain lower-case `sha512`, `sha384`, `sha256` or `sha1` digest, at most one per algorithm, and every one of them must match. Anything else (another algorithm such as `sha224`, `?options`, an upper-case name, two digests for one algorithm) makes the entry `UNVERIFIABLE`, because the package manager may check a digest scriptkitty does not. So does an integrity without a `sha512` digest on an entry whose tarball URL the lockfile does not record (npm without `resolved`, and pnpm, Bun and Deno entries fetched from the configured registry), and no pin can change that. npm merges a stronger digest from that registry into such an integrity and checks that one, so pinning the weak integrity would bind nothing. For pnpm, Bun and Deno the rule is a precaution; Yarn 1 always records `resolved`, so it is not affected. The remedies are a version published with a `sha512` integrity, or a lockfile that records the tarball URL (npm: drop `omit-lockfile-registry-resolved`). Very old sha1-only packages come out `UNVERIFIABLE` that way.
- npm lockfile URLs npm would not fetch from the registry. npm installs a registry-shaped `resolved` on a git host (bitbucket.org, github.com `/tree/<ref>/…`, git.sr.ht, gist.github.com) as a git dependency and skips the integrity check, so scriptkitty reads it as git, like npm does. Any other `resolved` outside the registry npm is configured with (registry.npmjs.org, the configured registry for the package, or scriptkitty's `--registry`) is an `UNVERIFIABLE` tarball, and so is every npm lockfile URL when scriptkitty cannot read which registry npm rewrites it to (an `.npmrc` it cannot parse). Under `--base`, the base's npm config decides which registry counts, so a PR cannot add its own host. Likewise a pnpm `tarball` URL that pnpm fetches as a git-hosted package (and prepares by running its scripts) is never a registry entry.
- git, tarball, file and patched sources. They are `UNVERIFIABLE` until you pin the exact commit or integrity. An entry that cannot be pinned, such as the weak-integrity entries above, stays `UNVERIFIABLE`.
- Scripts too complex to map to the files they launch (`opaque`). These are flagged as "launched files unknown" and pinned to the whole tarball. They are never passed silently.
- With `--base`: committed caches, `node_modules` and Yarn unplugged files that the PR adds, changes or removes. These checks are drift-only: what the base already had is trusted. npm is exempt, because `npm ci` deletes `node_modules`.
- With `--base`: a PR that approves its own scripts in the package manager's allowlist. Only the base's approvals count.

## It does *not* catch

- Code loaded *by* the launched file (`require('./lib/x')`) is not hashed. Neither is runtime code, or bundler and test plugins. This is not malware analysis.
- Install-time code the lockfile and the registry manifest don't mention, in an entry the base already had. npm's `hasInstallScript: false` and a manifest without scripts are trusted there, so a tarball whose own `package.json` disagrees slips through. With `--base`, entries the PR adds or changes are always downloaded. `--deep` downloads every tarball and closes this gap (Action input `deep`, GitLab `SCRIPTKITTY_DEEP`).
- Compromises that already existed when you ran `init`, because it inherits trust from your current approvals.
- Install steps that run *before* scriptkitty in your pipeline, and installs that are not frozen. Use `npm ci`, `--frozen-lockfile` or `--immutable`. Otherwise the package manager may re-resolve past the lockfile.
- A PR that edits both the lockfile **and** `scriptkitty.lock.json`. Use CODEOWNERS on the pin file. The PR comment, the MR note and the `scriptkitty` status say when the pin file changed, and a pin file with a duplicate key is refused.
- Your own project's and workspace members' lifecycle scripts (`postinstall` in your `package.json`). They are your code, in the PR diff.
- Yarn Berry's `yarnPath` release and plugins: vendored `.cjs` files that every `yarn` command runs. A PR can swap them. Put `.yarn/releases` and `.yarn/plugins` under CODEOWNERS.
- Lockfiles outside the root. Only the root's lockfiles are read, so a nested project installed by a later CI step passes. With `--base`, the CLI notes tracked lockfiles it skipped; run it once per project (`working-directory`).

## Trusting the result

- **GitHub:** for fork PRs, only the stage 2 `scriptkitty` status is trustworthy. Stage 1 runs the PR's own copy of the workflow. [Why](github-action.md#why-two-stages)
- **GitLab:** an MR pipeline runs the MR's own `.gitlab-ci.yml`, so the job result is not a tamper-proof gate. Enforce it with a pipeline execution policy. [Details](gitlab.md#trust-model)
- **Bun and Deno:** they read config from the checkout at startup. The release binaries are built with all config autoloading off. Run Bun with `--no-env-file --config=/dev/null` and Deno with `--no-config`. [Details](runtimes.md)

## Network use

- It fetches package manifests from the registry your config names, and tarballs from the lockfile's URL (or the manifest's `dist.tarball` when the lockfile has none), following redirects. The CI integrations also call the GitHub or GitLab API to comment.
- The tarball URL comes from the lockfile, so a PR chooses which URL gets fetched. That request carries no credentials unless it goes to your registry. On a self-hosted runner that can reach internal hosts, that makes it a probe, and the error details land in the PR comment. See [SECURITY.md](../SECURITY.md#known-limitations).
- It sends auth tokens only to the registry host they are configured for. It follows redirects by hand, so tokens never leave that origin.
- The only process it spawns is `git`, by absolute path from a `PATH` entry outside the checkout, never a `git` the checkout ships. `--offline` uses the local cache only and never touches the network.
