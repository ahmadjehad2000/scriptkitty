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
