# Using scriptkitty

scriptkitty reads your lockfile, finds the packages that run code at install time, and compares that code with
the approvals in `scriptkitty.lock.json`. It never installs packages and never runs package code. The only process
it starts is `git`.

`scriptkitty --help` lists every option. This page explains them.

## Commands

| Command | What it does |
|---|---|
| `check` | Reports new or changed install-time code. Report-only unless you pass `--fail-on`. |
| `init` | Pins the packages your package manager already approves, as they are today. It lists every other scripted package as `PENDING`. |
| `approve <pkg...> [--note "..."]` | Pins the current install-time code of these packages. Review first with `explain`. |
| `revoke <pkg...>` | Removes the pins of these packages. |
| `explain <pkg>` | Shows the install scripts, each launched file with its SHA-256, the digest, and how it compares with the pin. |
| `gitlab-note` | Posts or updates the merge request note in GitLab CI. See [gitlab.md](gitlab.md). |

### A typical first run

```sh
scriptkitty init                      # pin today's approvals and list the backlog
git add scriptkitty.lock.json         # and protect it with CODEOWNERS
scriptkitty explain <pkg>             # for each PENDING package you decide to keep
scriptkitty approve <pkg> --note "reviewed install.js"
```

`init` trusts what your package manager already approves. If one of those packages is already compromised,
`init` pins the compromise. Read the [threat model](../README.md#threat_model).

## `check`

```sh
scriptkitty check --base origin/main --fail-on
```

- **`--base <ref>`** compares with a git ref: in CI, the pull request's base SHA. The base lockfile tells a new
  package from an old one. The base's package-manager approvals are the only ones that count, so a pull request
  cannot approve its own install scripts by editing `allowScripts`. An approval covers only the entries of that
  package manager's own lockfile, so in a repository with `bun.lock` and `package-lock.json`, Bun's
  `trustedDependencies` approves nothing in `package-lock.json`. The registry configuration (`.npmrc`,
  `.yarnrc.yml`) is read from the base too. Committed caches, `node_modules` and Yarn unplugged folders are
  compared with the base only when you pass `--base`.
- **Without `--base`**, there is nothing to compare with, and only pinned digests are enforced:
  - a pinned package whose install code changed is still `CHANGED_APPROVED`;
  - an unpinned non-registry source is still `UNVERIFIABLE`;
  - a package that only your package manager approves is `PM_APPROVED_UNPINNED` (info), whatever its code is now;
  - a scripted package that is not approved is `PENDING`, which only warns.

  So `--fail-on` exits 0 for a new or changed script that no pin covers. Detecting changed or new install-time
  code needs a pin in `scriptkitty.lock.json` or a base. Every CI integration passes `--base`, and so should you.
- **`--base-lockfile <path>`** compares with a lockfile on disk. It has no base approvals, so package-manager
  approvals are ignored.
- **`--fail-on[=list]`** makes findings fail the run. On its own it means `changed,new,unverifiable`. The list
  can name `changed`, `new`, `unverifiable`, `pending`, `incomplete`, `any` or `none`.
- **`--deep`** downloads every registry tarball. Without it, a package that the lockfile or the registry manifest
  says has no install scripts is not downloaded, unless `--base` is given and the pull request added or changed
  it. See [What `--deep` adds](#what---deep-adds).
- **`--offline`** uses only the local cache. A package missing from it is `INCOMPLETE`.
- **`--registry <url>`** sets the default registry. **`--lockfile <path>`** analyses only that lockfile.
- **`--format text|json|sarif|gitlab`** and **`--output <file>`** choose the report format and where it goes.

## Findings

| Finding | Severity | `--fail-on` | Meaning |
|---|---|---|---|
| `CHANGED_APPROVED` | high | `changed` | An approved package's install-time code is not what was approved. Either its digest is not among its pins, or it is approved only by the package manager and its code differs from the base version's. This includes an approved package that gains a script it did not have. |
| `NEW_SCRIPTED` | high | `new` | Needs a base. A scripted package that is not approved and was not scripted under that name in the base, or whose install code changed since the base. Also a package that the package manager approves by name but that the base did not have ("approved by name; not in base"): an allowlist entry approves a name, not code. |
| `UNVERIFIABLE` | high | `unverifiable` | A git, tarball, file or patched source whose commit or integrity is not pinned. Also any package that the package manager would install from a committed cache, `node_modules` or unplugged folder that the pull request changed, and a registry entry whose integrity has no SRI the package manager is held to: none at all (npm, pnpm, Yarn 1), or one that is not strictly SRI: two different digests for one algorithm, a token of another algorithm (`sha224`, `md5`, …), `?options` or an upper-case name. npm's ssri accepts either digest, checks the strongest algorithm it can hash and skips tokens it cannot parse, so a server could send it other bytes than scriptkitty gets. Also a registry entry with no `sha512` digest whose tarball URL the lockfile does not record (npm without `resolved`; pnpm, Bun and Deno entries fetched from the configured registry), noted "weak integrity". npm merges the registry's stronger digest into such an integrity and checks that one; for pnpm, Bun and Deno the rule is a precaution, and Yarn 1 always records `resolved`. Such an entry cannot be pinned (`approve` refuses it, and an existing pin does not count). The remedies are a `sha512` integrity or a lockfile that records the tarball URL. A very old package published with only a sha1 digest is therefore always `UNVERIFIABLE` there. Also an npm registry entry whose `resolved` npm would not fetch from the registry: one on a git host that npm installs as a git dependency (shown as git), or one outside registry.npmjs.org, the registry npm is configured with for the package (the base's config under `--base`) and `--registry`; and any npm lockfile URL when scriptkitty cannot read the registry npm rewrites it to. |
| `PENDING` | warn | `pending` | A scripted package that nobody has approved, and that the base already had. This is the backlog `init` lists. |
| `INCOMPLETE` | warn | `incomplete` | It could not be analysed: the registry was unreachable, metadata was missing, offline mode had no cached copy, or the tarball did not match the lockfile integrity. A mismatch can mean tampering, so it also prints an `error:` line on stderr. |
| `PM_APPROVED_UNPINNED` | info | | Your package manager approves it and it has no scriptkitty pin yet. With a base, its install code is the same as the base version's. Without a base, every such package, changed or not. |
| `STALE_PIN` | info | | A pin for a package that is no longer in the lockfile. |

Notes on a finding:

- **launched files unknown**: the script is too complex to map to the files it runs, for example a shell
  pipeline. The digest then covers the whole tarball, so any change to any file voids the approval.
- **whole-tarball pin**: the tarball could not be read file by file, or a launched file is missing. The digest
  covers the whole tarball. Packages that run `node-gyp` are always pinned to the whole tarball as well.
- **registry manifest disagrees with tarball**: the scripts the registry advertises differ from the ones in the
  tarball. scriptkitty uses the tarball's.

A version bump with an identical digest produces no finding. That is what keeps the noise down.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | OK. Always 0 without `--fail-on`, whatever it found. |
| `1` | A finding named in `--fail-on`. |
| `2` | Usage or configuration error, for example a base ref that is not in the clone. |
| `3` | Under `--fail-on`, no failing finding but at least one `INCOMPLETE`: the run fails closed. |

A shallow clone without the base commit exits 2. In CI, fetch the full history (`fetch-depth: 0`,
`GIT_DEPTH: 0`).

## Output formats

| `--format` | Output |
|---|---|
| `text` | The one-line summary and a line per finding. Colour only on a terminal, and never with `NO_COLOR`. |
| `json` | The report, `schemaVersion: 1`, described by [`schema/report.v1.json`](../schema/report.v1.json). |
| `sarif` | SARIF 2.1.0 for code scanning. One rule per finding kind, located at the package's lockfile line. |
| `gitlab` | A GitLab Code Quality report. |

## Package managers

scriptkitty detects each lockfile in the project root and analyses all of them. Use `--lockfile` to pick one.
`init` and `check` read each package manager's own approvals. Most of these name a package, sometimes a version.
scriptkitty treats each one as an approval of the name, and its own digest pin is the real control.

| Package manager | Lockfile | Approvals it reads |
|---|---|---|
| npm | `package-lock.json` v2 or v3 (or `npm-shrinkwrap.json`). Version 1 is refused: regenerate it with npm 7 or newer. | `package.json#allowScripts` (npm 12) |
| pnpm | `pnpm-lock.yaml` v9 | `allowBuilds` in `pnpm-workspace.yaml` (pnpm 11 and newer). Older settings: `onlyBuiltDependencies`, `neverBuiltDependencies` and `ignoredBuiltDependencies`, in `pnpm-workspace.yaml` or `package.json#pnpm`. |
| Yarn 1 | `yarn.lock` v1 | None. Yarn 1 runs every install script, and the report says so. |
| Yarn Berry | `yarn.lock` with `__metadata` | `package.json#dependenciesMeta.<pkg>.built`, but only when `.yarnrc.yml` sets `enableScripts: false`. Otherwise Yarn may run every script, so nothing counts as approved. |
| Bun | `bun.lock` (text). `bun.lockb` alone is refused: run `bun install --save-text-lockfile`. | `package.json#trustedDependencies`. Bun's built-in default trusted list does not count as an approval. |
| Deno | `deno.lock`, `npm` section | `allowScripts` in the root `deno.json` or `deno.jsonc`. A blanket `true` approves nothing. |

Within one package manager's settings, a denial (`false`) for a name removes every approval of that name.

## The pin file

`scriptkitty.lock.json` sits next to your lockfile. `approve`, `revoke` and `init` write it with sorted keys, so
diffs stay small. A registry package can have several approved digests, each with the version it was first seen
at, the time, and your note. A non-registry package is pinned by its exact commit or integrity.

The file holds the approvals, so a pull request that edits it can approve its own install scripts. Require a code
owner review for it. A file with a duplicate key is refused, so what the reviewer read is what scriptkitty reads.

A source pin binds what the lockfile records. A remote tarball with neither an integrity nor a content id is pinned
by its URL alone, whose content can change; `approve` and `explain` warn about it. A `file:` source is pinned by
its path: its content is in your repository and shows in the pull request diff.

### Zero-install Yarn Berry

In a zero-install repository (a committed `.yarn/cache`), every dependency update changes committed cache zips.
Those are `UNVERIFIABLE` and cannot be pinned yet, so each such pull request fails the documented
`changed,new,unverifiable` gate until a maintainer reviews it and overrides the check. Plan for that before you
require the gate; pins that record artifact digests are planned.

## Cache

Manifests and tarballs are cached under `$XDG_CACHE_HOME/scriptkitty`, or `~/.cache/scriptkitty`. Tarballs are
stored by integrity and checked against it again on every read, because the cache directory is not trusted.
`--offline` reads only this cache.

## What `--deep` adds

By default scriptkitty downloads a tarball only when the lockfile or the registry manifest says the package has
install scripts. An npm lockfile entry with no `hasInstallScript`, or a manifest without install scripts, is
trusted. A tarball whose own `package.json` disagrees, or that ships a `binding.gyp` npm would build, slips
through.

With `--base`, that trust covers only entries the base already had. Every registry entry that the pull request adds
or changes (name, version, integrity, URL or script hint) is downloaded and read whatever its hint says, and so are
the base entries of the same name. The cost follows the pull request's lockfile diff. Without a base, the hints
decide.

`--deep` downloads and reads every registry tarball, including the ones the base already had. It is slower and
closes the gap for those too. In CI, set the Action's `deep: true` input or the GitLab variable
`SCRIPTKITTY_DEEP: "true"`.
