# GitLab CI

The template [`ci/gitlab/scriptkitty.gitlab-ci.yml`](../ci/gitlab/scriptkitty.gitlab-ci.yml) adds one job,
`scriptkitty`, to merge request pipelines. It compares the merge request against its base and shows new or
changed install scripts in the merge request's **Code Quality** widget. Optionally it also posts a merge request
note.

The job never installs packages or runs package code. scriptkitty reads lockfiles and git, and fetches registry
tarballs to fingerprint their install scripts.

**Read [Trust model](#trust-model) before relying on the job's result.** In a merge request pipeline, the job
result alone is not a tamper-proof merge gate.

## Quick start

1. Get the expected SHA-256 of `scriptkitty-linux-x64` for the version you pin. See
   [Getting SCRIPTKITTY_SHA256](#getting-scriptkitty_sha256).
2. Include the template and set the version and digest in your `.gitlab-ci.yml`. Copying the file into your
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
3. Protect the pin file with a code owner, for example this line in `CODEOWNERS`:
   `/scriptkitty.lock.json @your-group/security-reviewers`. Then turn on "Require approval from code owners" for
   the target branch.
4. Run `scriptkitty init` locally and commit `scriptkitty.lock.json`.

## What the job does

- **Stage `.pre`**, so it runs before any job that installs dependencies.
- **Only in merge request pipelines** (`$CI_PIPELINE_SOURCE == "merge_request_event"`).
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

So the template needs **no token by default**. The **Code Quality widget** shows the findings in the merge
request without any credentials.

If you still want the merge request note:

- Create a **project access token** with the **Reporter** role, the **`api`** scope (the notes API needs it), and
  a **short expiry**. Rotate it.
- Store it as the CI/CD variable `SCRIPTKITTY_GITLAB_TOKEN`, masked. Assume that anyone with push access can read
  it.
- Do not use a personal access token or a group token, and do not give the token a higher role. A leaked token
  then acts only in this one project and only until it expires, with Reporter rights: read the code and issues,
  comment, and label.
- Merge requests from forks run their pipeline in the fork, without your project's variables, so they get no
  note. The Code Quality report still works there.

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

## Testing and limits

There is **no live GitLab run in our CI**: scriptkitty's own CI runs on GitHub and has no GitLab project. The template is
covered by `test/unit/gitlab-template.test.ts`. That test parses the YAML and checks the job's shape (stage, rules,
`allow_failure`, variables, artifacts). It runs `bash -n` and `dash -n` on the script and checks that every
variable expansion is quoted. It also runs the script itself against a fake `curl` and a fake scriptkitty binary.
The cases are: a correct digest, a wrong digest, an empty or malformed digest, `SCRIPTKITTY_FAIL_ON`
pass-through, and planted `.scriptkitty.*` symlinks. The note client is tested against a mocked GitLab API in
`test/unit/gitlab.test.ts`. The template was also checked once by hand with `gitlab-ci-local` 4.76.1 (`--preview`,
`--list`). That covered GitLab's CI schema and the `allow_failure` rules. This check is not part of CI.
