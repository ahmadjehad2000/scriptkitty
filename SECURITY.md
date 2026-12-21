# Security policy

## Reporting a vulnerability

Please report vulnerabilities through GitHub private vulnerability reporting
(the "Report a vulnerability" button on the repository's Security tab). Do not
open public issues for security problems.

## Supported versions

Only the latest minor release is supported.

## Scope

In scope:

- Parser denial of service (lockfile, tarball, or config parsing that hangs,
  exhausts memory, or crashes).
- False-negative bypasses: any way a new or changed install script can avoid
  being reported or pinned.
- Leaking registry credentials, or sending them to a host other than the one
  they are configured for.
- Writing files outside the intended locations while reading a tarball.

## Known limitations

- **Lockfile URLs are fetched from the machine that runs scriptkitty.** A pull request chooses the tarball URL. On
  a self-hosted runner that can reach internal hosts, a fork pull request can make scriptkitty request them, and an
  `INCOMPLETE` finding echoes the origin, path and HTTP status into the pull request comment or merge request note.
  No credentials are sent to such a host. Run scriptkitty for fork pull requests on GitHub-hosted runners, or limit
  the runner's egress to your registries.
- **`scriptkitty.lock.json` is the trust anchor.** A pull request that edits it can approve its own install
  scripts. Require a code owner review for it. A pin file with a duplicate key is refused.
- The [README threat model](README.md#threat_model) lists what scriptkitty does not catch.

## Verifying releases

Release binaries come with `SHA256SUMS` and build provenance attestations. Verify them as
[docs/runtimes.md](docs/runtimes.md#verifying-a-binary) shows. The repository and npm settings the release
workflow depends on are recorded in [docs/release.md](docs/release.md).
