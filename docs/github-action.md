# GitHub Action

scriptkitty runs as two workflows. Stage 1 analyses each pull request for code scanning and the job summary.
Stage 2 runs it again where the pull request cannot reach, then comments on the pull request and posts the
`scriptkitty` commit status. That status is your merge gate.

Neither stage installs packages or runs package code. scriptkitty reads lockfiles and git, and fetches registry
tarballs to fingerprint their install scripts.

> **Released on GitHub and npm.** Pin the Action to the full commit SHA of a release tag. The recipes below use the
> Action and the release binaries only. For the npm package, `@ahmadjehad2000/scriptkitty`, see
> [docs/runtimes.md](runtimes.md#nodejs).

## Quick start

1. Copy [`scriptkitty-analyze.yml`](../.github/workflows/examples/scriptkitty-analyze.yml) and
   [`scriptkitty-comment.yml`](../.github/workflows/examples/scriptkitty-comment.yml) into `.github/workflows/`.
2. Replace `<pin-a-release-sha>` in both files with a release commit SHA (see [Pinning](#pinning-the-action)).
3. In branch protection or a ruleset for your default branch, require the status check **`scriptkitty`**. Pick
   GitHub Actions as its source if your settings offer that. Do not require stage 1's `analyze` check.
4. Protect the pin file with a code owner, for example this line in `.github/CODEOWNERS`:
   `/scriptkitty.lock.json @your-org/security-reviewers`. Then turn on "Require review from Code Owners".
5. Run `scriptkitty init` locally and commit `scriptkitty.lock.json`.

Stage 2 runs from the copy of `scriptkitty-comment.yml` on your default branch. It only starts working once that
file is merged there.

## Why two stages

A workflow that comments on a pull request or sets a status needs a token that can write. A pull request from a
fork never gets one:

- **`pull_request`** runs with a read-only token on fork pull requests. It also runs the *pull request's own copy*
  of the workflow file. A fork can edit stage 1 to skip the analysis, forge the JSON artifact, or report success.
  **Stage 1's check and artifact are not trustworthy on fork pull requests.**
- **`pull_request_target`** has a write token and secrets, and it is the classic "pwn request": checking out and
  processing the pull request head there hands that token to the attacker. scriptkitty never uses it.
- **`workflow_run`** (stage 2) runs the workflow file from the default branch, with a token that can write. The
  pull request cannot change that file. So stage 2 does the authoritative work itself:
  1. It finds every open pull request in this repository whose head is the run's head commit. It takes them from
     the `workflow_run` payload, from the `pr-number` input, and from a scan of the open pull requests. The scan
     catches fork pull requests, which have no `pull_requests` entry in the payload, and the same commit opened
     from another fork or branch. Each one is checked via the API: it must be open, target this repository, and
     still have that head. A pull request that was updated since is passed over, because the run for its new head
     checks it. If none qualifies, stage 2 skips with a notice. If more than 10 share the head, it posts an
     `error` status and analyses nothing.
  2. It checks that the checkout is exactly that head commit. The checkout is data only: `persist-credentials:
     false`, no install, no scripts.
  3. It runs `scriptkitty check --base <base SHA>` from the repository root, once for each distinct base. The
     registry configuration (`.npmrc`, `.yarnrc.yml`) is read from the base commit, not from the pull request.
  4. It works out itself whether `scriptkitty.lock.json` changed. Nothing is read from stage 1's artifact.
  5. It creates or updates one marker comment (`<!-- scriptkitty -->`) on each pull request, showing the result
     for that pull request's own base.
  6. It posts one commit status `scriptkitty` on the head commit. A status belongs to the commit, not to a pull
     request, so it takes the worst result over all the bases: `error` (an analysis could not run), then
     `failure` (per `fail-on`), then `success`. When the pull requests have different bases, the description
     names the base branch that decided it. Without this, opening a second pull request with the same commit
     against a cleaner branch could turn the gate green for the first one. When `scriptkitty.lock.json` changed,
     the description ends with `; scriptkitty.lock.json changed`.

If a pull request deletes or renames stage 1, stage 2 never runs. No `scriptkitty` status is posted, so the
required check stays pending and the pull request cannot merge. The gate fails closed.

Anyone with write access can push a branch with edited workflows, and those run with a write token, so they could
post a fake `scriptkitty` status. The gate protects against pull requests from forks, not against collaborators
who can already write to the repository.

### The pin file can approve itself

Approvals live in `scriptkitty.lock.json`. A pull request that edits it can approve its own install scripts. The
stage 2 comment puts a warning at the top whenever the file changed between base and head. Your real defence is a
required code-owner review of that file (step 4 above).

## Requirements

- **`fetch-depth: 0`** on checkout, so the base commit is present. Without it scriptkitty stops with
  `base ref <sha> not found; in CI use actions/checkout with fetch-depth: 0` rather than comparing against nothing.
- **Run scriptkitty before any install step.** It reads the lockfile and the committed tree. An install, or a
  restored dependency cache, changes the working tree it reads. The recipes run it straight after checkout.
- **Use frozen installs everywhere else in CI**: `npm ci`, `pnpm install --frozen-lockfile`,
  `yarn install --immutable` (Yarn Berry) or `yarn install --frozen-lockfile` (Yarn 1),
  `bun install --frozen-lockfile` (or `bun ci`), and `deno install --frozen`. A non-frozen install re-resolves when
  the lockfile and the manifest disagree, so what gets installed can differ from the lockfile scriptkitty checked.
- **Run from the repository root.** SARIF locations are relative to the directory scriptkitty runs in, and code
  scanning resolves them from the root. `working-directory` defaults to the workspace root.
- **Output files go to `$RUNNER_TEMP`**, outside the checkout. `report-path` and `sarif-path` are resolved against
  it, and a path inside the checkout is refused.
- **One run per project.** Only the lockfiles in `working-directory` are read. A nested project (for example
  `docs/site/package-lock.json`) that a later step installs is not checked: add one more stage 1 and stage 2 step
  for it with its own `working-directory`. The run (which passes `--base`) prints a note naming tracked lockfiles it did not analyse.
- **Use the Action, never the pull request's own copy.** Do not run scriptkitty in CI from a dev dependency: that
  copy comes from the pull request's lockfile and needs an install first, so the pull request picks its checker.
- **GitHub-hosted runners for fork pull requests.** A pull request chooses the tarball URLs scriptkitty fetches. On
  a self-hosted runner that can reach internal hosts, that is a probe whose errors land in the comment. See
  [SECURITY.md](../SECURITY.md#known-limitations).
- **Zero-install Yarn Berry repositories** (a committed `.yarn/cache`): every dependency update changes committed
  cache zips. Those are `UNVERIFIABLE` and cannot be pinned, so each such pull request fails the
  `changed,new,unverifiable` gate until a maintainer reviews it and overrides the check. Plan for that before you
  require the status.

## Pinning the action

Reference scriptkitty, and every other action, by a full 40-character commit SHA, with the tag in a comment. A tag
or branch name can be moved to point at other code. The recipes say `<pin-a-release-sha>`: this placeholder is
deliberately not a valid SHA, so a workflow you forgot to edit fails instead of running something unpinned. To
find the SHA of a release (an annotated tag peels to its commit with `^{}`):

```sh
git ls-remote https://github.com/ahmadjehad2000/scriptkitty 'refs/tags/v0.1.3^{}' 'refs/tags/v0.1.3'
```

Use the `^{}` line if there is one, otherwise the plain tag line:

```yaml
uses: ahmadjehad2000/scriptkitty/action@<40-hex commit sha> # v0.1.3
```

## Recipes

### Stage 1: `scriptkitty-analyze.yml`

```yaml
# scriptkitty stage 1 of 2 (copy to .github/workflows/scriptkitty-analyze.yml). See docs/github-action.md.
#
# Code scanning (SARIF) and a job summary. NOT a merge gate: on a fork pull request GitHub runs the fork's own
# copy of this file, so its result can be forged. Require the `scriptkitty` status that stage 2
# (scriptkitty-comment.yml) posts instead. Keep this file's `name:`: stage 2 triggers on it.
#
# Replace <pin-a-release-sha> with the full commit SHA of a scriptkitty release (docs/github-action.md).
name: scriptkitty-analyze

on:
  pull_request:

permissions: {}

jobs:
  analyze:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write # SARIF upload
      actions: read # SARIF upload in private repositories
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0 # the base commit must be present
          persist-credentials: false
      # Before any install step: scriptkitty reads lockfiles and git only, and an install could change what it reads.
      - id: sk
        uses: ahmadjehad2000/scriptkitty/action@<pin-a-release-sha> # v0.1.3
        with:
          mode: analyze
      - if: always() && steps.sk.outputs.findings != '' && github.event.pull_request.head.repo.full_name == github.repository
        uses: github/codeql-action/upload-sarif@536ab0cf61cdc964bbc218ac93b5274e7c297b2c # v4.39.7
        with:
          sarif_file: ${{ runner.temp }}/scriptkitty.sarif
          category: scriptkitty
      - if: always() && steps.sk.outputs.findings != ''
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: scriptkitty-report
          path: ${{ runner.temp }}/scriptkitty-report.json
          retention-days: 7
```

### Stage 2: `scriptkitty-comment.yml`

```yaml
# scriptkitty stage 2 of 2 (copy to .github/workflows/scriptkitty-comment.yml). See docs/github-action.md.
#
# Runs after stage 1 with THIS file as it is on the default branch (workflow_run), so a pull request cannot change
# it. It checks out the pull request head as data (no install, no scripts, no credentials), runs scriptkitty
# itself, comments on the pull request and posts the `scriptkitty` commit status on its head commit.
# Branch protection must require that status. Stage 1's artifact and check are never used.
#
# Replace <pin-a-release-sha> with the full commit SHA of a scriptkitty release (docs/github-action.md).
name: scriptkitty-comment

on:
  workflow_run:
    workflows: [scriptkitty-analyze]
    types: [completed]

permissions: {}

jobs:
  comment:
    if: github.event.workflow_run.event == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
      statuses: write
    steps:
      # The pull request head commit, fetched from this repository (fork commits are reachable through the pull
      # request ref) with full history, so the base commit is present too. Data only: nothing here runs it.
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: ${{ github.event.workflow_run.head_sha }}
          fetch-depth: 0
          persist-credentials: false
      # Verifies the pull request still has this head (otherwise skips), runs `check --base <PR base sha>`,
      # upserts the comment and posts the status.
      - uses: ahmadjehad2000/scriptkitty/action@<pin-a-release-sha> # v0.1.3
        with:
          mode: comment
          fail-on: changed,new,unverifiable
```

The stage 2 job has `contents: read` to check out the head, `pull-requests: write` to comment, and
`statuses: write` to post the status. It needs no `actions: read`, because it never downloads stage 1's artifact.

## Inputs

| Input | Default | |
|---|---|---|
| `mode` | `analyze` | `analyze` (stage 1, `pull_request`) or `comment` (stage 2, `workflow_run`). |
| `base` | the pull request base SHA | Base commit for `analyze`. `comment` takes the base from the pull request via the API. |
| `fail-on` | empty | Finding kinds that fail the check: `changed`, `new`, `unverifiable`, `pending`, `incomplete`, `any`, `none`. In stage 2 they decide the `scriptkitty` status, and empty means `changed,new,unverifiable`, so a gate without `fail-on` fails closed; set `none` for a report-only status. In stage 1, empty is report only. |
| `deep` | `false` | `true` passes `--deep`: every registry tarball is downloaded, whatever the lockfile and the registry manifest say. Entries the pull request adds or changes are downloaded either way. See [What `--deep` adds](usage.md#what---deep-adds). |
| `registry` | empty | Default registry URL (`scriptkitty check --registry`). |
| `report-path` | `scriptkitty-report.json` | JSON report, under `$RUNNER_TEMP`. |
| `sarif-path` | `scriptkitty.sarif` | SARIF (analyze), under `$RUNNER_TEMP`. |
| `github-token` | `github.token` | Comment mode: posts the comment and the status. |
| `pr-number` | empty | Comment mode: an extra pull request to consider. Every open pull request with the run's head is found anyway, and each is verified. |
| `working-directory` | `.` | Repository root to analyse, relative to the workspace. |

## Outputs

| Output | |
|---|---|
| `findings` | Number of findings. |
| `high` | Number of high-severity findings (changed, new, unverifiable). |
| `exit-code` | `scriptkitty check` exit code: 0 ok, 1 policy failure, 2 usage or configuration error, 3 incomplete under `fail-on`. |

The step fails when `exit-code` is not 0. The job summary shows the markdown report. Every string in it and in the
pull request comment comes from the lockfile or the registry, so each one is sanitized: control and bidi characters
are escaped, and mentions, HTML comments, links and HTML are neutralized.

## Private registries

Registry credentials come from the allowlisted environment variables `NPM_TOKEN`, `NODE_AUTH_TOKEN`,
`NPM_AUTH_TOKEN` and `YARN_NPM_AUTH_TOKEN`, or from names you list in `SCRIPTKITTY_AUTH_ENV`. Set them with `env:` on
the scriptkitty step. Stage 2 can read secrets, and that is safe there: no pull request code runs, and the registry
configuration comes from the base commit. A token is only ever sent to the registry it is configured for.
