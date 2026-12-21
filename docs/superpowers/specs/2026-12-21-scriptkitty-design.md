# scriptkitty 🐱 — install-script drift guard (design)

## Context

The pitch was a cross-PM allowlist *migration helper*. Its own "verdict changer" has happened: npm v12 (GitHub changelog, 2026-06-09) blocks dependency install scripts by default via `allowScripts` + `npm approve-scripts`/`deny-scripts`; pnpm 11 replaced `onlyBuiltDependencies` with `allowBuilds` and made `strictDepBuilds` default. Generating allowlists is now redundant.

What is still missing: those allowlists are **name-based** (`pkg: true`, `--all`, `allowBuilds: true`). Shai-Hulud compromised *legitimate* packages, so an approved name that ships a new, malicious `preinstall` in a patch bump runs it silently. Shai-Hulud 2.0's `preinstall: node setup_bun.js` also shows that hashing script *text* alone is useless, because the payload is in the referenced file.

**scriptkitty = a lockfile-only drift guard.** It pins each approval to a content hash of the install script plus the files that script launches. On every PR it reports (a) new packages with install scripts and (b) already-approved packages whose new version adds or changes install-time code. It never installs and never executes package code. It reports only by default; failing the build is opt-in.

Repo state: empty (`claude/epic-cerf-nq9sr9`, no commits). Greenfield.

## Decisions (from Q&A)

| Topic | Decision |
|---|---|
| Positioning | Drift guard. **No allowlist generation**, no malware detection, no script content analysis beyond locating launched files |
| Hash scope | Script text of `preinstall`/`install`/`postinstall` (+ implicit `node-gyp rebuild` when `binding.gyp`/`gypfile`) **+ files the script plainly launches**, read from the tarball |
| Package managers, release 1 | npm, pnpm, Yarn classic, Yarn Berry, Bun (text `bun.lock`), Deno (`deno.lock`). `bun.lockb` → clear error + migration command |
| Network | Offline-first: lockfile data first; registry manifests and tarballs only when needed; disk cache; `.npmrc`/`.yarnrc.yml` registries + auth |
| Pin store | One root `scriptkitty.lock.json`, written by `scriptkitty approve`, guarded by CODEOWNERS |
| Bootstrap | `init` imports existing PM approvals (npm allowScripts, pnpm allowBuilds, Bun trustedDependencies, Yarn dependenciesMeta.built, Deno allow-scripts) and pins them as they are today; all other scripted packages are listed as `pending` |
| Non-registry deps | git/tarball/file: always `UNVERIFIABLE` (high); approval pins the exact commit SHA / integrity from the lockfile; nothing is fetched |
| Fail policy | Report-only by default. `--fail-on` default set = `changed,new,unverifiable`; `pending` only warns |
| Approval flow | Local CLI only, no bot with write access |
| CI | GitHub Action (two-stage, fork-safe), GitLab CI template, pre-commit hook. Outputs: text, JSON, SARIF, GitLab Code Quality |
| Runtimes | Runs on Node 20/22/24, Bun, Deno (least-privilege flags), plus standalone binaries via `bun build --compile` |
| Deps budget | Runtime: only `yaml`. Hand-written, fuzzed parsers for ustar (node:zlib), yarn.lock v1, bun.lock JSONC, .npmrc. No CLI framework. Dev deps are fine (vitest, fast-check, typescript, tsdown/esbuild) |
| Repo | MIT, SECURITY.md, README with THREAT_MODEL section, synthetic fixtures only (`@kitty-fixture/*`), all actions SHA-pinned, 20 s demo GIF, light cat theme |

## Architecture

```
lockfile(s) ──► adapter ──► ResolvedPackage[] ─┐
PM config   ──► approvals reader ──► Approval[] ├─► diff/policy ──► Finding[] ──► reporters (text|json|sarif|gitlab)
base ref (git show) ──► adapter ──► base set ──┘          ▲
registry (manifest, tarball; cached, integrity-checked) ──► scriptHash()
scriptkitty.lock.json ──► Pin[] ───────────────────────────┘
```

Core types (`src/core/model.ts`):
- `ResolvedPackage { name, version, source: registry|git|tarball|file|link|workspace, resolved?, integrity?, hasInstallScript: true|false|'unknown', paths: string[] }`
- `ScriptFingerprint { hashVersion: 1, scripts: Record<'preinstall'|'install'|'postinstall', string>, launched: Record<path, sha256>, opaque: boolean, digest: sha256 }`. `opaque=true` when a script can't be mapped to launched files (complex shell). The finding then says "launched files unknown".
- `Pin { name, approvals: [{ digest, firstVersion, approvedAt, note? }] }` for registry packages, or `{ name, source, commit|integrity }` for non-registry ones. Multiple digests per name are allowed. **A version bump with an identical digest passes silently.** That is what keeps the noise down.
- `Finding { kind: CHANGED_APPROVED|NEW_SCRIPTED|UNVERIFIABLE|PENDING|PM_APPROVED_UNPINNED|STALE_PIN|INCOMPLETE, severity, pkg, fromVersion?, toVersion, detail }`

Diff rules (`src/core/diff.ts`), given head set H, base set B (optional) and pins P:
- `CHANGED_APPROVED` (high): name is approved (pin **or** PM allowlist), and the head digest is not among the pinned digests (or, if approved only by the PM, ≠ base version's digest). This includes "approved package gained a script it previously lacked".
- `NEW_SCRIPTED` (high): scripted in H, not scripted under that name in B, not pinned.
- `UNVERIFIABLE` (high): a non-registry source whose commit/integrity is not pinned.
- `PENDING` (warn): scripted, unpinned, already present in B (init backlog).
- `PM_APPROVED_UNPINNED` (info), `STALE_PIN` (info).
- `INCOMPLETE` (warn; error under `--fail-on`): registry unreachable or no metadata. **Under `--fail-on`, fail closed** (exit 3).

Launched-file extraction (`src/core/launch.ts`): a conservative tokenizer over each script. It recognises `node|bun|deno run|sh|bash|tsx|ts-node <relpath>`, `./<relpath>`, `node-gyp rebuild` (→ `binding.gyp`), and `&&`/`;` chains. It only resolves paths inside the package root. Anything else → `opaque`. It never interprets the file contents (that is static analysis, which is out of scope).

Registry (`src/registry/`): `GET {registry}/{name}/{version}` manifest (full, for `scripts`/`gypfile`). Fetch the tarball **only** for packages that are scripted and need a fingerprint. **Verify the tarball against the lockfile integrity (SRI) before reading it**; a mismatch → `INCOMPLETE` + a loud error. The cache is content-addressed by integrity under `$XDG_CACHE_HOME/scriptkitty`. Config: `.npmrc` (registry, `@scope:registry`, `//host/:_authToken=${ENV}`), `.yarnrc.yml` (`npmRegistryServer`, `npmScopes`), `NPM_CONFIG_REGISTRY`, `--registry`. Concurrency is capped (8), with retry/backoff on 429/5xx.

## Package-manager adapters

Each adapter is `src/lockfiles/<pm>.ts` (lockfile → `ResolvedPackage[]`) plus `src/approvals/<pm>.ts` (PM config → name-based approvals, read-only). Detection: `src/lockfiles/detect.ts`. If several lockfiles are present → analyse all, or `--lockfile` picks one.

| PM | Lockfile | Script signal in lockfile | Approvals read from |
|---|---|---|---|
| npm | `package-lock.json` v2/v3 (`packages`) — v1 → error | `hasInstallScript` | `package.json#allowScripts` (npm 12) |
| pnpm | `pnpm-lock.yaml` v9 (`packages`+`snapshots`) | `requiresBuild` if present, else `unknown` → registry | `pnpm-workspace.yaml#allowBuilds` (11), legacy `onlyBuiltDependencies` (10, package.json `pnpm.*` too) |
| Yarn classic | `yarn.lock` v1 (hand parser) | none → registry | none (Yarn 1 runs everything; report says so) |
| Yarn Berry | `yarn.lock` (YAML, `__metadata`) | none → registry | `.yarnrc.yml#enableScripts`, `package.json#dependenciesMeta.<pkg>.built` |
| Bun | `bun.lock` (JSONC) | none in lockfile (to verify) → registry | `package.json#trustedDependencies` (+ note Bun's built-in default trust list) |
| Deno | `deno.lock` v4/v5 `npm` section | none → registry | `deno.json` allow-scripts config / documented `--allow-scripts` usage (to verify) |

**Facts to re-verify against primary docs at implementation time** (the secondary sources conflicted): exact npm 12 `allowScripts` schema (name vs `name@version` keys, what `--all` writes); whether pnpm lockfile v9 still carries `requiresBuild`; `bun.lock` per-package fields; deno.lock current version and Deno's config key for allow-scripts; Bun's default trusted list. Each adapter gets a short `// spec:` comment linking the doc it was written against.

## CLI (`src/cli.ts`, no framework, hand-rolled argv parser)

```
scriptkitty check   [--base <git-ref>|--base-lockfile <path>] [--format text|json|sarif|gitlab]
                    [--fail-on changed,new,unverifiable|any|none] [--offline] [--lockfile <p>] [--registry <url>]
scriptkitty init                     # import PM approvals → scriptkitty.lock.json, list pending
scriptkitty approve <pkg...> [--note "..."]   # pins current digest(s)
scriptkitty revoke  <pkg...>
scriptkitty explain <pkg>            # show scripts, launched files, digests, diff vs pin
```
`--base` reads the old lockfile and approvals via `git show <ref>:<path>`. This spawns `git` only and never package code. Default: report-only, exit 0. Exit codes: 0 ok · 1 policy failure · 2 usage/config error · 3 incomplete analysis under `--fail-on`.

One-line text summary: `🐱 412 deps · 6 run install scripts · 1 changed since approval (@kitty-fixture/hairball 1.0.0→1.0.1) · 0 new · 0 unverifiable`

Reporters (`src/report/`): text (TTY colour off when `NO_COLOR`/non-TTY); JSON (stable schema, `schemaVersion: 1`, also the Action's artifact contract); SARIF 2.1.0 (one rule per finding kind, location = lockfile line of the package entry); GitLab Code Quality JSON.

## CI/CD integrations

**GitHub Action** (`action/`, JS action on `node24`, `dist/` committed and built reproducibly; a CI job rebuilds it and diffs). Fork-safe two-stage recipe, documented and tested:
- `scriptkitty-analyze.yml`: `on: pull_request`, `permissions: contents: read`. It checks out with `fetch-depth: 0`, runs `check --base ${{ github.event.pull_request.base.sha }} --format json` + SARIF, uploads the JSON as an artifact, writes the job summary, and uploads the SARIF (code scanning). Sets the check result per `fail-on`.
- `scriptkitty-comment.yml`: `on: workflow_run`, `permissions: pull-requests: write, actions: read`. It **never checks out PR code**: it downloads the artifact, validates it against the JSON schema, takes the PR number from the `workflow_run` payload (not from the artifact), and upserts one comment found by a hidden marker `<!-- scriptkitty -->`. All artifact strings are escaped before markdown rendering, since package names are attacker-controlled.
- Action inputs: `base`, `fail-on`, `format`, `registry`, `mode: analyze|comment`.

**GitLab CI** (`ci/gitlab/scriptkitty.gitlab-ci.yml`, includable template): an MR-pipeline job running `check --base $CI_MERGE_REQUEST_DIFF_BASE_SHA`. Produces `artifacts:reports:codequality` and posts an optional MR note (upserted by marker) when `SCRIPTKITTY_GITLAB_TOKEN` (project access token, `api` scope) is set. Uses the version-pinned binary, with its checksum verified, instead of a floating `npx`.

**Pre-commit**: `.pre-commit-hooks.yaml` (id `scriptkitty`, files match the lockfile names, `check --base HEAD --offline`), plus husky and lefthook snippets in the docs.

**Dogfood**: the repo's own CI runs `scriptkitty check --fail-on any` on itself. CI also asserts zero runtime deps have install scripts.

## Runtimes and distribution

- Source uses only `node:` builtins that work across Node/Bun/Deno: `fs/promises`, `crypto`, `zlib`, `child_process` (for git), `path`, plus global `fetch`. No native addons.
- Node 20/22/24 (ubuntu + windows, for path handling); `bun test`/`bunx scriptkitty`; Deno: `deno run --allow-read --allow-run=git --allow-env --allow-net=<registry host> npm:scriptkitty`, documented as the least-privilege invocation and run in CI.
- Binaries: `bun build --compile` for linux-x64/arm64, darwin-arm64/x64, windows-x64, with SHA256SUMS + `actions/attest-build-provenance`.
- npm publish via trusted publishing (OIDC) with provenance; no long-lived tokens.

## Repo layout

```
src/{cli.ts, core/{model,hash,launch,diff,policy,pins}.ts, lockfiles/{detect,npm,pnpm,yarn-classic,yarn-berry,bun,deno}.ts,
     approvals/{npm,pnpm,yarn,bun,deno}.ts, registry/{client,config,tar,cache,integrity}.ts, report/{text,json,sarif,gitlab}.ts, util/{jsonc,git}.ts}
action/{action.yml, src/{analyze,comment}.ts, dist/}
ci/gitlab/scriptkitty.gitlab-ci.yml   .pre-commit-hooks.yaml
test/{unit/**, fixtures/<pm>/<scenario>/{base,head}/, fake-registry/, conformance/, fuzz/}
docs/{github-action.md, gitlab.md, pre-commit.md, runtimes.md}   demo/demo.tape
.github/workflows/{ci,runtimes,conformance,action-e2e,dist-check,dogfood,codeql,release}.yml
README.md (incl. ## THREAT_MODEL)  SECURITY.md  LICENSE (MIT)  CODEOWNERS  schema/report.v1.json
```

## Testing (TDD per module)

- **Unit**: hash canonicalisation (key order, CRLF normalisation, path separators); launch extraction table tests (incl. `node setup_bun.js`, `node-gyp rebuild`, path traversal `../x` rejected, opaque shells); diff/policy truth table over every finding kind; pin file round-trip; `.npmrc` parsing incl. `${ENV}` expansion and scoped auth.
- **Fake registry** (`test/fake-registry/`): an in-process HTTP server that builds manifests + ustar tarballs on the fly from fixture specs, so no network is used. Scenarios include tarball-integrity mismatch, 429/500, and a missing version.
- **Fixtures**: per PM, base/head pairs: `bump-adds-postinstall`, `approved-script-changed`, `approved-launched-file-changed` (script text identical, `setup.js` changed — the Shai-Hulud 2.0 case), `bump-no-change` (must be silent), `git-dep`, `workspaces`, `multiple-versions`. Names only `@kitty-fixture/*`; no real secrets anywhere (a CI grep guards this).
- **Fuzz**: fast-check property tests for the tar, yarn v1, JSONC and .npmrc parsers (no crash, bounded memory, no path escape).
- **Conformance (the "works with real PMs" proof)**: a CI matrix job installs pinned real npm 10/11/12, pnpm 9/10/11, Yarn 1/4, Bun 1.x, Deno 2.x. It **generates lockfiles** against the fake registry (`--package-lock-only` / `--lockfile-only` / `--mode=update-lockfile` / equivalents, scripts disabled), then runs scriptkitty and compares the findings to golden JSON. This catches lockfile format drift.
- **Action e2e**: a workflow running `uses: ./action` on fixture dirs; asserts outputs, SARIF validity (schema), and comment-body rendering (escaping attacker-controlled names). The comment stage is tested against a mocked GitHub API.
- **GitLab**: the template is linted with `gitlab-ci-local` (dry run); the MR-note client is tested against a mocked API. **Limitation:** there is no live GitLab run unless a GitLab test project is provided.
- **Runtimes**: the same test suite under Bun; a Deno smoke run with the least-privilege flags (it must not need `--allow-all`); compiled binary smoke tests per OS.

## Commit identity

All commits are authored and committed as the repo owner, set **repo-locally** (not global) before the first commit:
`git config user.name "ahmadjehad2000"` and `git config user.email "94564758+ahmadjehad2000@users.noreply.github.com"`. That is GitHub's noreply address for account id 94564758 (looked up via the repo API). It links commits to the account without putting a personal email into public history. Verify with `git log -1 --format='%an <%ae> / %cn <%ce>'`. The session's `Co-Authored-By: Claude` / `Claude-Session` trailers stay unless the owner says to drop them.

## Phases (each ends green in CI)

0. Scaffold: set the commit identity above, then TS strict, ESM, tsdown build, vitest, lint, LICENSE/SECURITY/CODEOWNERS, SHA-pinned workflows with `permissions: {}` defaults. Write the design spec to `docs/superpowers/specs/2026-12-21-scriptkitty-design.md`, then invoke writing-plans for the task breakdown.
1. Core: model, hash, launch, pins, diff/policy, text+JSON reporters, registry client + tar + cache + integrity, npm adapter, `check`/`init`/`approve`/`revoke`/`explain`.
2. Adapters: pnpm, Yarn classic, Yarn Berry, Bun, Deno, plus approval readers; conformance matrix.
3. CI: SARIF + GitLab reporters, GitHub Action two-stage + dist-check, GitLab template, pre-commit.
4. Runtimes + release: Bun/Deno CI, compiled binaries, attestations, trusted publishing (dry run until the user authorises a real publish).
5. Docs + demo: README (one-liner pitch, quickstart per PM/CI, THREAT_MODEL), demo GIF via `vhs demo/demo.tape` (a `@kitty-fixture/fluffy` 1.0.0→1.0.1 bump gaining `postinstall`, ~20 s).

## THREAT_MODEL (README section, honest limits)

Catches: new install-time code in the lockfile; changed scripts or launched entry files in approved packages; tarballs not matching lockfile integrity; non-registry sources.
Does **not** catch: code loaded *by* the launched file (`require('./lib/x')`); malicious runtime (non-install) code; bundler/test-time plugins; a compromise already present at `init` time (it inherits trust from existing PM approvals); install steps that run *before* scriptkitty in the pipeline (order matters on npm <12 / Yarn); a PR that edits both the lockfile and `scriptkitty.lock.json` (mitigation: CODEOWNERS on the pin file, and the PR comment highlights pin-file changes). It also states its own network use: manifests and tarballs from the configured registry, with auth tokens sent only to the matching host.

## Verification (end-to-end)

1. `npm test` (unit + fuzz + fake-registry integration) is green on Node 20/22/24; `bun test` green; Deno smoke passes with no `--allow-all`.
2. Conformance matrix: golden findings match for all 6 PMs × scenarios. `bump-no-change` yields zero high findings; the Shai-Hulud-style `approved-launched-file-changed` yields `CHANGED_APPROVED`.
3. Action e2e on a fixture PR: comment upserted once, SARIF accepted by the schema, `fail-on` flips the exit code; a fork-PR simulation shows the analyze stage has a read-only token.
4. `scriptkitty check --fail-on any` on this repo: clean. `dist-check`: no diff.
5. Manual: run the compiled binary on a throwaway fixture repo; record the demo GIF.

Rollback: everything is additive and report-only by default. Consumers disable it by removing the workflow/include/hook; a bad release is deprecated on npm and the Action tag is moved back to the previous SHA.

## Risks and counter-argument

- **Strongest counter-argument:** npm/pnpm could add digest-pinned approvals natively (npm 12 may already pin versions; this needs verifying). Then scriptkitty becomes a thin multi-PM reporter. *What would change the verdict:* npm or pnpm shipping content-hash approvals, or Socket/Snyk shipping a free "approved package's install script changed" PR check.
- Scope risk: 6 PMs + 4 runtime targets in release 1 is about 2.5× the MVP. The conformance matrix is the main cost and the main protection against lockfile format drift.
- False negatives from `opaque` scripts: surfaced explicitly, never silently passed.
