# Changelog

## 0.1.3

- The README renders correctly on npmjs.com: its links and the demo image are absolute GitHub URLs.
- First release published to npm by the release workflow, through npm trusted publishing, with npm provenance.

## 0.1.2

- The npm package is renamed to `@ahmadjehad2000/scriptkitty`. npm refused the unscoped name `scriptkitty` as too similar to the existing, unrelated package `script-kitty`. The CLI command is unchanged: it is still `scriptkitty`, and so are the release binaries and the GitHub Action.
- The release workflow takes the npm tarball's file name from `npm pack --json` instead of hard-coding it (a scoped package packs to `ahmadjehad2000-scriptkitty-<version>.tgz`).
- Published to npm as `@ahmadjehad2000/scriptkitty`; this version has no npm provenance (first manual publish); provenance from the next release.

## 0.1.1

- Fix the npm publish step: it now publishes `./out/<tarball>` instead of a GitHub shorthand that npm misread (the 0.1.0 publish failed on this).
- Version bump only otherwise; this version was not published to npm.

## 0.1.0

GitHub-only release: five binaries, `SHA256SUMS` and attestations. Nothing was published to npm.

Security fixes since the first review:

- Strict SRI rules: malformed or non-strong integrity values are rejected.
- Weak-integrity entries (such as sha1) are flagged instead of trusted.
- npm `resolved` URLs that point at git hosts are classified as git sources.
- The Windows git lookup finds `git` by absolute path outside the checkout.
- Approvals are read per package manager, each from its own config.
- Comment mode fails closed.
