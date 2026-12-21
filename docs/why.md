# Why scriptkitty

## Install scripts are now opt-in. Approvals still don't see the code.

**npm 12** no longer runs dependency `preinstall`, `install` or `postinstall` scripts unless the project allows
them. You approve packages with `npm approve-scripts`, and the allowlist lands in `package.json#allowScripts`
[[1]](#sources). By default `npm approve-scripts` writes version-pinned entries (`pkg@1.2.3`).
`--no-allow-scripts-pin` writes name-only entries that allow any future version [[2]](#sources).

**pnpm** keeps the same kind of list in `allowBuilds` in `pnpm-workspace.yaml`. It replaced
`onlyBuiltDependencies` and related settings in pnpm 11. Keys are package names, or names with versions. A package
that is not listed is not built [[3]](#sources).

Both are a real improvement. But each entry approves a name or a `name@version`. Neither records what the install
script is, or what the file it launches contains:

- A **name-only** entry approves every future version, including a hijacked patch release.
- A **version-pinned** entry asks again on every bump. What the reviewer then sees is a version string in
  `package.json`, `1.2.3` → `1.2.4`, not the code that changed.

## What the attacks did

- **Shai-Hulud (September 2025).** A self-replicating worm compromised over 500 npm packages. It harvested
  credentials and published compromised versions as the compromised developer [[4]](#sources).
- **Shai-Hulud 2.0 (November 2025).** It infected *legitimate* packages. It added two files, `setup_bun.js` and
  `bun_environment.js`, added a preinstall script that runs them, bumped the patch version and republished
  [[5]](#sources)[[6]](#sources). The injected script was `"preinstall": "node setup_bun.js"`
  [[7]](#sources).

So the line in `package.json` was short and plain. The payload was in the file it launched. A check that hashes
only the script text would miss a change to `setup_bun.js`. scriptkitty hashes the script *and* the files it
launches, reads them from the tarball the lockfile names, and checks that tarball against the lockfile's
integrity first.

## How it compares

| | Approves | Records the install code | Runs where | What it does about a change |
|---|---|---|---|---|
| npm 12 `allowScripts` / `approve-scripts` [[1]](#sources)[[2]](#sources) | a name, or `name@version` (the default) | no | `npm install` | A name-only entry runs the new version. A pinned entry skips it until someone re-approves. |
| pnpm `allowBuilds` / `approve-builds` [[3]](#sources) | a name, `name@version`, or for git, a repository or an exact commit | no | `pnpm install` | Same as npm: a name runs the new version, a version must be approved again. |
| LavaMoat `allow-scripts` [[8]](#sources) | a dependency path, with its version since v5 | no | after install, `allow-scripts run` runs the allowed scripts | A new version is not allowed until the allowlist is updated. |
| Socket for GitHub [[9]](#sources) | n/a (it reports) | it analyses the package code itself | a GitHub app, on pull requests | Comments when a new package has an install script, or a new version introduces one. |
| **scriptkitty** | a SHA-256 of the scripts and the files they launch | yes, the digest is the approval | CLI, CI, pre-commit, before any install | A bump with identical install code passes silently. Changed code is `CHANGED_APPROVED`. |

scriptkitty does not replace your package manager's allowlist. Keep the allowlist: it is what stops the script
from running. scriptkitty is the reviewer's check on top. It tells you, in the pull request, when the code behind
an approval changed. It reads npm, pnpm, Yarn, Bun and Deno lockfiles, so one check covers a mixed repository.

It is not malware analysis. It does not read the code it hashes, or the files that code loads in turn. See the
[threat model](../README.md#threat_model).

## Sources

Each source was fetched and read on 2026-12-21. Every claim above is checked against the source cited for it.

1. GitHub Changelog, "Upcoming breaking changes for npm v12", 2026-06-09.
   <https://github.blog/changelog/2026-06-09-upcoming-breaking-changes-for-npm-v12/>
2. npm Docs, `npm approve-scripts` (npm v12).
   <https://docs.npmjs.com/cli/v12/commands/npm-approve-scripts>
3. pnpm Docs, Settings: build (`strictDepBuilds`, `allowBuilds`).
   <https://pnpm.io/settings/build>
4. CISA, "Widespread Supply Chain Compromise Impacting npm Ecosystem", 2025-09-23.
   <https://www.cisa.gov/news-events/alerts/2025/09/23/widespread-supply-chain-compromise-impacting-npm-ecosystem>
5. Datadog Security Labs, "The Shai-Hulud 2.0 npm worm: analysis, and what you need to know", 2025-11-25.
   <https://securitylabs.datadoghq.com/articles/shai-hulud-2.0-npm-worm/>
6. Wiz Blog, "Shai-Hulud 2.0 Supply Chain Attack: 25K+ Repos Exposing Secrets".
   <https://www.wiz.io/blog/shai-hulud-2-0-ongoing-supply-chain-attack>
7. Trend Micro research, "Shai-hulud 2.0 Campaign Targets Cloud and Developer Ecosystems".
   <https://www.trendmicro.com/en_us/research/25/k/shai-hulud-2-0-targets-cloud-and-developer-systems.html>
8. `@lavamoat/allow-scripts` README (latest version 5.1.1), as the npm registry serves it.
   <https://registry.npmjs.org/@lavamoat%2fallow-scripts>
9. Socket Docs, "Guide to Socket for GitHub".
   <https://docs.socket.dev/docs/socket-for-github>
