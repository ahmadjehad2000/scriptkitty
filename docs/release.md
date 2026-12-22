# Releasing scriptkitty (maintainers)

[`.github/workflows/release.yml`](../.github/workflows/release.yml) runs when a tag `v*` is pushed. It has four jobs:

1. `build` builds the five binaries, `SHA256SUMS` and the npm tarball from the tagged commit.
2. `attest` adds a build provenance attestation to every binary and to `SHA256SUMS`.
3. `github-release` creates the GitHub release.
4. `npm-publish` publishes to npm with provenance, through npm trusted publishing.

The workflow's safeguards depend on settings that live outside the repository: in the GitHub repository settings
and on npmjs.com. Nothing in git records or enforces them.

**Without the settings below, the publish job runs unprotected.**

- **No `release` environment.** If the environment does not exist, GitHub creates it on the first run with no
  protection rules. `npm-publish` then publishes without anyone approving it, and npm still accepts the publish,
  because the trusted publisher only checks the environment's name.
- **No tag ruleset.** Anyone with write access can push a `v*` tag at any commit. `build`, `attest` and
  `github-release` are not behind the environment, so they would create a release with attested binaries for that
  commit. Those binaries pass `gh attestation verify --signer-workflow …/release.yml`, the check that
  [docs/runtimes.md](runtimes.md#verifying-a-binary) tells users to run.

Set everything up once, before the first tag, and check it again before each release.

## Required settings

### 1. Tag ruleset on `v*`

In GitHub, open **Settings → Rules → Rulesets → New ruleset → New tag ruleset**:

- **Name:** `release tags`.
- **Enforcement status:** Active.
- **Target tags:** add the pattern `v*`.
- **Rules:** **Restrict creations**, **Restrict updates** and **Restrict deletions**. Also turn on **Block force
  pushes**.
- **Bypass list:** only the maintainers who may release, as a role or a team.

The ruleset is the control: it decides who can create a release tag, and stops anyone moving or deleting a
published one. `build` also fails unless the tagged commit is an ancestor of `main` (it fetches `main` without
credentials and runs `git merge-base --is-ancestor`). That only stops an accidental tag, such as one on an
unmerged commit. It is not a security control: anyone allowed to create the tag can choose a commit that is
already on `main`. The unauthenticated fetch assumes the repository is public, which attestations that anyone can
verify need anyway.

### 2. Environment `release`

In GitHub, open **Settings → Environments → New environment** and name it `release`:

- **Required reviewers:** the maintainers who approve npm publishes. Turn on **Prevent self-review**, so the person
  who pushed the tag cannot approve it alone. With a single maintainer, leave **Prevent self-review** off: it
  would block the only person who can approve. The approval is then a deliberate second look, not a second person.
- **Deployment branches and tags:** choose **Selected branches and tags**, and add a rule of type **Tag** with the
  pattern `v*`. Only tag runs can then deploy to the environment.
- **Secrets:** do not add any. The publish uses no npm token.

### 3. npm trusted publisher

On npmjs.com, open the package **@ahmadjehad2000/scriptkitty → Settings → Trusted publishing**, and add a GitHub
Actions publisher:

| Field | Value |
|---|---|
| Organization or user | `ahmadjehad2000` |
| Repository | `scriptkitty` |
| Workflow filename | `release.yml` |
| Environment | `release` |
| Allowed actions | **Allow npm publish** checked; **Allow npm dist-tag** unchecked |

Every field is case-sensitive and npm does not check them when you save. **Allow npm publish** is off by default:
without it the publisher may only stage a publish, and `npm publish` in the workflow fails with `ENEEDAUTH`
(this is what failed the first two attempts at v0.1.3). A new publisher shows "Pending validation" until its first
publish, which must happen within two days. To retry after a fix, re-run the failed `npm-publish` job; no new tag is
needed.

Then, under **Publishing access**, choose **Require two-factor authentication and disallow tokens**. After that, only
the trusted publisher, or a maintainer using 2FA, can publish.

`npm-publish` trades its OIDC token for a short-lived publish token. It needs npm 11.5.1 or newer, which the job
checks; Node 24 includes it.

## First publish: bootstrapping a package that does not exist yet

`@ahmadjehad2000/scriptkitty@0.1.2` was published this way, so the package now exists.

npm has let you add a trusted publisher only to a package that already exists. If npmjs.com now lets you add one
before the first publish, do that and skip this section. Otherwise, publish the first version by hand, from the
tarball the workflow built:

1. Set up the tag ruleset and the `release` environment, as above.
2. Push the tag. Let `build`, `attest` and `github-release` finish.
3. When `npm-publish` waits for approval, **reject** it. No trusted publisher exists yet, so it would fail anyway.
4. On a trusted machine, download the tarball from that run within 7 days, before the artifact expires:

   ```sh
   gh run download <run-id> --repo ahmadjehad2000/scriptkitty --name release --dir out
   sha256sum out/ahmadjehad2000-scriptkitty-<version>.tgz
   ```

   Compare that digest with the `npm tarball … sha256 …` line in the log of the `build` job's **npm tarball** step.
   The package is scoped, so `npm pack` names the tarball `ahmadjehad2000-scriptkitty-<version>.tgz`.

5. Log in with `npm login`, using an account with 2FA. Do not create an automation token. Then publish without
   running any script:

   ```sh
   npm publish ./out/ahmadjehad2000-scriptkitty-<version>.tgz --access public --ignore-scripts
   ```

   This first version has no npm provenance, because provenance can only be produced in CI. Its GitHub release
   binaries are still attested.

6. Configure the trusted publisher and the publishing access, as above. Then run `npm logout`.
7. From the next tag on, `npm-publish` publishes with provenance after a reviewer approves it.

## Checklist for each release

1. Set the same version in `package.json`, in `package-lock.json` (run `npm install --ignore-scripts
   --package-lock-only`), in `src/version.ts`, and in `SCRIPTKITTY_VERSION` in
   `ci/gitlab/scriptkitty.gitlab-ci.yml` (both the default and the example in the header comment). Update the pinned version in `README.md` and `docs/`.
   Merge to `main`.
2. Check that `ci`, `dist-check`, `runtimes`, `conformance`, `dogfood` and `codeql` are green on that commit.
3. Check that the settings above are still in place.
4. Tag the merged commit and push the tag:

   ```sh
   git tag -s v<version> <commit on main>
   git push origin v<version>
   ```

   `build` fails unless:

   - the tag equals `v` + the `package.json` version;
   - the tag equals `v` + `VERSION` in `src/version.ts`;
   - the commit is on `main`.

5. Approve `npm-publish` in the `release` environment once the GitHub release looks right.

## Verifying a release afterwards

Run the same checks as users, from [docs/runtimes.md](runtimes.md#verifying-a-binary), on a machine that did not
build the release:

```sh
v=<version>
gh release download "v$v" --repo ahmadjehad2000/scriptkitty --dir "verify-$v"
cd "verify-$v"
for f in scriptkitty-linux-x64 scriptkitty-linux-arm64 scriptkitty-darwin-x64 scriptkitty-darwin-arm64 scriptkitty-windows-x64.exe SHA256SUMS; do
  gh attestation verify "$f" --repo ahmadjehad2000/scriptkitty \
    --signer-workflow ahmadjehad2000/scriptkitty/.github/workflows/release.yml --source-ref "refs/tags/v$v"
done
sha256sum -c SHA256SUMS
```

Every file must verify, and `SHA256SUMS` must list exactly the five binaries.

For npm:

- The package page on npmjs.com shows a provenance statement that links this repository, `release.yml` and the
  tag. The bootstrapped first version has none.
- In a project that installs the package, `npm audit signatures` checks the registry signatures and the
  provenance.

GitLab template users pin `SCRIPTKITTY_SHA256` to the `scriptkitty-linux-x64` line of the verified `SHA256SUMS`;
see [docs/gitlab.md](gitlab.md#getting-scriptkitty_sha256).
