# Changelog

## 0.1.1

- Fix the npm publish step: it now publishes `./out/<tarball>` instead of a GitHub shorthand that npm misread (the 0.1.0 publish failed on this).
- Version bump only otherwise; the npm package is still not published.

## 0.1.0

GitHub-only release: five binaries, `SHA256SUMS` and attestations. Nothing was published to npm.

Security fixes since the first review:

- Strict SRI rules: malformed or non-strong integrity values are rejected.
- Weak-integrity entries (such as sha1) are flagged instead of trusted.
- npm `resolved` URLs that point at git hosts are classified as git sources.
- The Windows git lookup finds `git` by absolute path outside the checkout.
- Approvals are read per package manager, each from its own config.
- Comment mode fails closed.
