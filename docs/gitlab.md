# GitLab CI

The template [`ci/gitlab/scriptkitty.gitlab-ci.yml`](../ci/gitlab/scriptkitty.gitlab-ci.yml) adds one job,
`scriptkitty`, to merge request pipelines and to default-branch pipelines. In a merge request pipeline it compares
the merge request against its base, prints the findings to the job log and shows new or changed install scripts in
the merge request's **Code Quality** widget. Optionally it also posts a merge request note. On the default branch
it writes the Code Quality base report that the widget compares against.

The job never installs packages or runs package code. scriptkitty reads lockfiles and git, and fetches registry
tarballs to fingerprint their install scripts.

**Read [Trust model](#trust-model) before relying on the job's result.** In a merge request pipeline, the job
result alone is not a tamper-proof merge gate.

> **Not released yet.** There are no release binaries yet, so there is no `SCRIPTKITTY_SHA256` to set and the job
> fails closed. The template works once the first release exists.

## Quick start

1. Get the expected SHA-256 of `scriptkitty-linux-x64` for the version you pin. See
   [Getting SCRIPTKITTY_SHA256](#getting-scriptkitty_sha256).
2. Make sure the project runs merge request pipelines. See
   [Requires merge request pipelines](#requires-merge-request-pipelines).
3. Include the template and set the version and digest in your `.gitlab-ci.yml`. Copying the file into your
   repository and using `include: local` is the safest choice. A `remote` include should name a commit SHA, never
   a branch:

   ```yaml
   include:
     - remote: https://raw.githubusercontent.com/ahmadjehad2000/scriptkitty/<commit-sha>/ci/gitlab/scriptkitty.gitlab-ci.yml

   scriptkitty:
     variables:
       SCRIPTKITTY_VERSION: "0.1.0"
       SCRIPTKITTY_SHA256: "<64 hex digits>"
   ```

   GitLab merges your `scriptkitty:` block into the included job. The digest is not a secret, so keeping it in the
   file next to the version means the two are reviewed and changed together.
4. Protect the pin file with a code owner, for example this line in `CODEOWNERS`:
   `/scriptkitty.lock.json @your-group/security-reviewers`. Then turn on "Require approval from code owners" for
   the target branch.
5. Run `scriptkitty init` locally and commit `scriptkitty.lock.json`.

## Requires merge request pipelines

The job runs in the `.pre` stage, so it comes before any install job. GitLab does not create a pipeline whose only
jobs are in `.pre` or `.post`. In a project that runs only branch pipelines (GitLab's default), a merge request
pipeline would contain nothing but `scriptkitty`, so it is never created and the job silently never runs. The same
applies to the default branch: some other job must run there too.

So the project needs merge request pipelines, with at least one job besides `scriptkitty` in them. The usual
`workflow: rules` runs merge request pipelines, and runs branch pipelines only when the branch has no open merge
request. That also avoids a duplicate branch pipeline next to every merge request pipeline:

```yaml
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH && $CI_OPEN_MERGE_REQUESTS
      when: never
    - if: $CI_COMMIT_BRANCH
```

Your other jobs must also be allowed to run in merge request pipelines. A job whose `rules:` or `only:` names only
branches does not run in them. After the first merge request, check the pipeline list. You should see a pipeline
labelled "merge request" that contains `scriptkitty`.

## Where the findings appear

- **The job log.** The merge request path always prints the text report (`check --format text`) to the log,
  sanitized like every other CLI output. No token or base report is needed. The default-branch path prints its
  report too.
- **The Code Quality widget** on the merge request. GitLab compares the merge request's report with the report from
  the latest pipeline of the target branch, and shows the difference. Without a target-branch report, the widget
  may show nothing. That is why the job also runs on the default branch. There it runs `check` **without `--base`**
  and with no `--fail-on` and no note, writes only `gl-code-quality-report.json`, and is always `allow_failure: true`.
  - Install scripts that already existed and are not approved are `PENDING` in both reports, so they match.
  - What the merge request adds or changes (`NEW_SCRIPTED`, `CHANGED_APPROVED`, …) appears as new.
  - Merge requests that target a branch other than the default branch have no base report.
- **The merge request note**, only if you opt into a token. See [Tokens](#tokens-the-default-is-none).

The widget's behaviour without a base report, and with this base report, is not verified on a live GitLab
instance. Treat the job log as the source that always works.

## What the job does

- **Stage `.pre`**, so it runs before any job that installs dependencies.
- **In merge request pipelines** (`$CI_PIPELINE_SOURCE == "merge_request_event"`), and **on the default branch**
  (`$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH`) to write the Code Quality base report. See
  [Where the findings appear](#where-the-findings-appear).
- **It inherits nothing from `default:`.** It sets `inherit: default: false`, `before_script: []`,
  `after_script: []` and `cache: []`. A project-wide `before_script: [npm ci]` would otherwise run in this job and
  execute exactly the install scripts it reports. A restored `node_modules/` cache would change what it reads.
  Runner `tags` from `default:` are not inherited either. Add them in your `scriptkitty:` block if your runners
  need them.
- **`GIT_DEPTH: 0`**, so the base commit `$CI_MERGE_REQUEST_DIFF_BASE_SHA` is in the clone. scriptkitty reads the
  base's lockfile, approvals and registry configuration (`.npmrc`, `.yarnrc.yml`) from that commit. It never
  takes the registry configuration from the merge request.
- It **fails closed** when `SCRIPTKITTY_SHA256` is empty or is not 64 lowercase hex digits, before downloading
  anything.
- It downloads `scriptkitty-linux-x64` for `SCRIPTKITTY_VERSION` from the GitHub release into a fresh temporary
  directory outside the checkout. It checks the file with
  `echo "$SCRIPTKITTY_SHA256  scriptkitty-linux-x64" | sha256sum -c -`, and a mismatch stops the job before the
  binary runs. The job does not download `SHA256SUMS`: a checksum file from the same place as the binary only
  repeats what TLS already guarantees.
- It runs from the repository root (`$CI_PROJECT_DIR`). First it removes any `.scriptkitty.*` path the checkout
  contains. Then it writes its reports into a new directory made by `mktemp -d "$CI_PROJECT_DIR/.scriptkitty.XXXXXX"`.
  GitLab only uploads artifacts from inside the project directory, and the checkout belongs to the merge request
  author. A fixed output path could already exist there as a symlink pointing somewhere else. A fresh `mktemp`
  directory cannot.
- `check --base "$CI_MERGE_REQUEST_DIFF_BASE_SHA" --format gitlab` writes `gl-code-quality-report.json`, which
  `artifacts:reports:codequality` uploads (glob `.scriptkitty.*/gl-code-quality-report.json`).
- `check ... --format json` writes `scriptkitty-report.json`, which is kept as a plain artifact for 30 days.
- `check ... --format text` prints the findings to the job log. Its exit code is ignored.
- `gitlab-note --report …` posts the merge request note when `SCRIPTKITTY_GITLAB_TOKEN` is set. Otherwise it
  prints `skipping MR note` and exits 0. If posting fails, the job logs a warning. A failed note does not change
  the job's result.
- The job ends with the exit code of the Code Quality run: 0 ok, 1 policy failure under `SCRIPTKITTY_FAIL_ON`,
  2 usage or configuration error, 3 incomplete analysis under `SCRIPTKITTY_FAIL_ON`.

### Variables

| Variable | Default | |
|---|---|---|
| `SCRIPTKITTY_VERSION` | `0.1.0` | Release to download. Change it together with `SCRIPTKITTY_SHA256`. |
| `SCRIPTKITTY_SHA256` | none (required) | SHA-256 of that release's `scriptkitty-linux-x64`. |
| `SCRIPTKITTY_FAIL_ON` | empty | A `--fail-on` list, such as `changed,new,unverifiable`. When set, it is passed through and the job stops being `allow_failure`. |
| `SCRIPTKITTY_DEEP` | empty | `true` passes `--deep` to every check: every registry tarball is downloaded, whatever the lockfile and the registry manifest say. Entries the merge request adds or changes are downloaded either way. Any value but `true`, `false` or empty fails the job. |
| `SCRIPTKITTY_GITLAB_TOKEN` | empty | Opt-in token for the merge request note. Read [Trust model](#trust-model) first. |

The template does not give `SCRIPTKITTY_SHA256` or `SCRIPTKITTY_FAIL_ON` a default value. A default on the job
would hide a value you set in the top-level `variables:`, because job variables take precedence. `rules:` reads
`SCRIPTKITTY_FAIL_ON`, so set it in the top-level `variables:` or in the project's CI/CD settings.

When `SCRIPTKITTY_FAIL_ON` is unset, the job is `allow_failure: true` and is report-only, as the CLI is by default.
When it is set, the job is `allow_failure: false`.

### Image

The job uses `buildpack-deps:bookworm-scm`, pinned by digest. It needs `sh`, `curl`, `git`, `sha256sum` and
`mktemp`, on glibc Linux x64, because the release binary targets that platform. To use your own image, override
`image:` in your `scriptkitty:` block, and pin it by digest too.

### Getting SCRIPTKITTY_SHA256

Every release publishes `SHA256SUMS` with a build provenance attestation. On a trusted machine, check the file
against the attestation, then take the digest from the `scriptkitty-linux-x64` line:

```sh
gh release download v0.1.0 --repo ahmadjehad2000/scriptkitty --pattern SHA256SUMS
gh attestation verify SHA256SUMS --repo ahmadjehad2000/scriptkitty
grep ' scriptkitty-linux-x64$' SHA256SUMS
```

You can also download the binary and verify it directly with
`gh attestation verify scriptkitty-linux-x64 --repo ahmadjehad2000/scriptkitty`. Then use the output of
`sha256sum scriptkitty-linux-x64`.

## Trust model

### The job result is not a tamper-proof merge gate

A merge request pipeline runs the `.gitlab-ci.yml` from the merge request's own source branch. The author of a
merge request can therefore delete the job, change its script, or make it always pass. GitLab's "Pipelines must
succeed" setting then accepts the result. This is unlike the GitHub Action, whose stage 2 runs from the default
branch.

To enforce the check on merge requests you do not trust, run the job from configuration the merge request cannot
edit:

- a **pipeline execution policy**, which injects the job into every pipeline of the projects the policy covers
  (GitLab Ultimate), or
- a **compliance pipeline** (compliance framework), the older mechanism that pipeline execution policies replace.

Without one of these, treat the Code Quality widget and the note as information for reviewers. Branch rules still
apply: a code owner's approval of `scriptkitty.lock.json` and of lockfile changes does not depend on the
pipeline.

### Tokens: the default is none

Any variable that a merge request pipeline can read can be exfiltrated by anyone who can push a branch to the
project, because they can edit the pipeline that reads it. Masking only hides the value in the job log. Protected
variables are not available to pipelines on unprotected branches, which is where merge requests usually come from.
So a note token has to be readable by exactly those pipelines.

So the template needs **no token by default**. The job log and the **Code Quality widget** show the findings
without any credentials. The widget needs the default-branch base report; see
[Where the findings appear](#where-the-findings-appear).

If you still want the merge request note:

- Create a **project access token** with the **Reporter** role, the **`api`** scope (the notes API needs it), and
  a **short expiry**. Rotate it.
- Store it as the CI/CD variable `SCRIPTKITTY_GITLAB_TOKEN`, masked. Assume that anyone with push access can read
  it.
- Do not use a personal access token or a group token, and do not give the token a higher role. A leaked token
  then acts only in this one project and only until it expires, with Reporter rights: read the code and issues,
  comment, and label.
- Merge requests from forks normally run their pipeline in the fork, without your project's variables, so they
  get no note. But a project member can run a fork merge request's pipeline **in the parent project** (Run
  pipeline on the merge request). That pipeline runs the fork's code and `.gitlab-ci.yml` with your project's
  variables, `SCRIPTKITTY_GITLAB_TOKEN` and registry tokens included. Only do that after reviewing the fork's
  changes.

### How the note is written

- The note starts with the hidden marker `<!-- scriptkitty -->`. scriptkitty updates only a note that carries
  the marker **and** was written by the token's own user, which it looks up with `GET /user`. A marker note that
  anyone else wrote is left alone. If the update returns 403 or 404, scriptkitty creates a new note.
- The notes listing is paged (`x-next-page`, or a `Link: rel="next"` header) and capped at 100 pages. The
  `PRIVATE-TOKEN` header is sent only to the origin and path of `CI_API_V4_URL`. Redirects are refused, a paging
  link that points elsewhere is an error, and no message prints the token.
- When `scriptkitty.lock.json` differs from the merge request base, the note opens with a warning. Approvals live
  in that file, so a merge request that edits it can approve its own install scripts.
- GitLab runs **quick actions** from note lines that start with `/` (`/approve`, `/merge`, `/label`, …), with
  the token user's role. It also expands references: `@user`, `@all`, `#1`, `!1`, `~label`, `%milestone`, `&epic`,
  `$…$` math and `[[wiki]]`. In the note, every line starts with fixed text. Every string that comes from the
  lockfile or the registry is shown in a code span, where GitLab expands nothing: package names, versions,
  details, paths and reasons. Newlines and other control characters inside those strings are printed as `\uXXXX`
  escapes, so they cannot start a new line.

## Requirements

- **Run scriptkitty before any install.** The job's `.pre` stage takes care of this. A dependency cache restored
  into the checkout would change what it reads.
- **Use frozen installs everywhere else in CI**: `npm ci`, `pnpm install --frozen-lockfile`,
  `yarn install --immutable`, `bun install --frozen-lockfile`, `deno install --frozen`.
- **Only the root's lockfiles are read.** A nested project (for example `docs/site/package-lock.json`) that a later
  job installs is not checked. In merge request pipelines the job log notes tracked lockfiles the run did not analyse.
- **Use the template's verified binary, never the merge request's own copy** of scriptkitty (a dev dependency
  comes from the merge request's lockfile, so the merge request would pick its checker).
- **Runners for fork merge requests.** A merge request chooses the tarball URLs scriptkitty fetches. On a runner
  that can reach internal hosts, that is a probe whose errors land in the note and the report. See
  [SECURITY.md](../SECURITY.md#known-limitations).
- **Zero-install Yarn Berry projects** (a committed `.yarn/cache`): every dependency update changes committed
  cache zips, which are `UNVERIFIABLE` and cannot be pinned, so each such merge request fails a
  `changed,new,unverifiable` gate until a maintainer reviews it.

## Testing and limits

There is **no live GitLab run in our CI**: scriptkitty's own CI runs on GitHub and has no GitLab project. The template is
covered by `test/unit/gitlab-template.test.ts`. That test parses the YAML and checks the job's shape (stage, rules,
`allow_failure`, variables, artifacts). It runs `bash -n` and `dash -n` on the script and checks that every
variable expansion is quoted. It also runs the script itself against a fake `curl` and a fake scriptkitty binary.
The cases are: a correct digest, a wrong digest, an empty or malformed digest, `SCRIPTKITTY_FAIL_ON`
pass-through, and planted `.scriptkitty.*` symlinks. The note client is tested against a mocked GitLab API in
`test/unit/gitlab.test.ts`. The template was also checked by hand with `gitlab-ci-local` 4.76.1 (`--preview`, `--list`, and a run with
`--force-shell-executor` against the same fakes). That covered GitLab's CI schema, the `allow_failure` rules and
the default-branch rule. It also showed that a hostile `default: before_script` runs in other jobs but not in
`scriptkitty`. This check is not part of CI.

Not verified on a live GitLab:
- that a glob works in `artifacts:reports:codequality`;
- that `rules:if` sees `SCRIPTKITTY_FAIL_ON` set in the top-level `variables:` or the project settings;
- that a `.pre`-only pipeline is not created, which GitLab documents;
- how the Code Quality widget behaves with and without the default-branch base report.
