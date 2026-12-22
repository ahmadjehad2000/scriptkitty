<div align="center">

# 🐱 scriptkitty

**Your allowlist trusts the name. scriptkitty checks the code.**

Catch a hijacked dependency the moment its install script changes, before `npm install` runs it.

[![ci](https://github.com/ahmadjehad2000/scriptkitty/actions/workflows/ci.yml/badge.svg)](https://github.com/ahmadjehad2000/scriptkitty/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@ahmadjehad2000/scriptkitty)](https://www.npmjs.com/package/@ahmadjehad2000/scriptkitty)
[![license](https://img.shields.io/badge/license-MIT-blue)](https://github.com/ahmadjehad2000/scriptkitty/blob/main/LICENSE)

npm · pnpm · Yarn 1 · Yarn Berry · Bun · Deno

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/ahmadjehad2000/scriptkitty/main/demo/scriptkitty.gif" width="840" alt="scriptkitty check is clean; after a bump of @kitty-fixture/fluffy from 1.0.0 to 1.0.1, which gains postinstall: node setup.js, scriptkitty check --base main reports HIGH CHANGED_APPROVED, and explain shows the script and the digest of setup.js">
</p>

## Try it

```bash
npx --yes @ahmadjehad2000/scriptkitty@0.1.3 check --base origin/main
```

It reads your lockfile, never installs anything and never runs package code.

## The problem

npm 12 and pnpm now block install scripts unless you approve them. But an approval is a name, at best a version:
`"esbuild": true`. Nothing in it says *what the script does*.

So when a package you trust is hijacked and a patch release adds this:

```diff
  "scripts": {
+   "preinstall": "node setup_bun.js",
    "postinstall": "node install.js"
  }
```

a name-only approval runs it, and a version-pinned one shows you `1.0.0 → 1.0.1` and nothing else.
That is how Shai-Hulud 2.0 spread, and the payload was in `setup_bun.js`, not the script line. [More →](https://github.com/ahmadjehad2000/scriptkitty/blob/main/docs/why.md)

## What scriptkitty does

It pins each approval to a SHA-256 of the install scripts **and the files they launch**, read from the
integrity-checked tarball. Change one byte of `setup_bun.js` and the pin breaks. Bump a version without touching
install code and nothing happens.

On every pull request it reports:

| Finding | Meaning |
|---|---|
| `CHANGED_APPROVED` | Install code of an approved package changed |
| `NEW_SCRIPTED` | A new dependency brings an install script |
| `UNVERIFIABLE` | A git, tarball or file source, or bytes scriptkitty can't verify |
| `PENDING` | A scripted package nobody has reviewed yet |

Healthy runs are one line:

```text
🐱 412 deps · 6 run install scripts · 0 changed since approval · 0 new · 0 unverifiable
```

Report-only by default. Add `--fail-on` to block the merge. Exit codes: `0` ok · `1` policy failure · `2` usage error · `3` incomplete analysis under `--fail-on`.

## Set it up

Pin it as a dev dependency (the command is `scriptkitty`):

```bash
npm install --save-dev --save-exact --ignore-scripts @ahmadjehad2000/scriptkitty@0.1.3
npx --no -- scriptkitty init        # turn your existing approvals into pins
npx --no -- scriptkitty check --base origin/main --fail-on
npx --no -- scriptkitty approve @kitty-fixture/hairball --note "reviewed setup.js"
```

Pins live in `scriptkitty.lock.json`. Put it under CODEOWNERS. Always pass `--base`.

No Node.js? Grab an [attested binary](https://github.com/ahmadjehad2000/scriptkitty/releases) ([verify it](https://github.com/ahmadjehad2000/scriptkitty/blob/main/docs/runtimes.md#verifying-a-binary)). Bun and Deno: [docs/runtimes.md](https://github.com/ahmadjehad2000/scriptkitty/blob/main/docs/runtimes.md). All commands and formats (JSON, SARIF, GitLab): [docs/usage.md](https://github.com/ahmadjehad2000/scriptkitty/blob/main/docs/usage.md).

## In CI

- **GitHub Actions:** a [fork-safe two-stage Action](https://github.com/ahmadjehad2000/scriptkitty/blob/main/docs/github-action.md). Require the `scriptkitty` status.
- **GitLab CI:** an [includable template](https://github.com/ahmadjehad2000/scriptkitty/blob/main/docs/gitlab.md) with a Code Quality report.
- **Locally:** a [pre-commit hook](https://github.com/ahmadjehad2000/scriptkitty/blob/main/docs/pre-commit.md), plus husky and lefthook snippets.

Run it before any install step.

## Why trust it

- **Lockfiles are treated as hostile.** Every parser is strict, linear-time and differential-tested against the real package manager. When they disagree, scriptkitty refuses instead of guessing.
- **It checks what actually gets installed:** the registry your package manager really uses, the lockfile integrity, and the URLs npm would really fetch.
- **Small.** One runtime dependency (`yaml`). Releases ship with SHA-256 sums and build provenance attestations.

## THREAT_MODEL

**It catches**

> Changes are detected against a **pin** in `scriptkitty.lock.json` or against a **base** (`--base <ref>`, which every CI integration passes). Without either, only pinned digests are enforced. A new scripted dependency is then just `PENDING`, so `--fail-on` still exits 0.

- A pinned package whose scripts or launched files changed.
- With `--base`: a new scripted dependency, even one your package manager's allowlist already names.
- With `--base`: committed caches, `node_modules` and unplugged files the PR changes, and a PR that approves its own scripts.
- Tarballs that don't match the lockfile, integrity values the package manager could read differently, and lockfile URLs npm would fetch from somewhere else. All `UNVERIFIABLE` or `INCOMPLETE`, never trusted.

**It does *not* catch**

- Code loaded *by* the launched file (`require('./lib/x')`), runtime code, or bundler plugins. It is not malware analysis.
- Compromises that already existed when you ran `init`.
- Install steps that run before scriptkitty, or installs that aren't frozen (`npm ci`, `--frozen-lockfile`).
- A PR that edits the lockfile and `scriptkitty.lock.json` together. That's what CODEOWNERS is for.

**Network use**

Registry manifests and tarballs only. Auth tokens go only to the registry they belong to. `--offline` never touches the network.

The complete list, including the GitHub and GitLab trust model, is in [docs/threat-model.md](https://github.com/ahmadjehad2000/scriptkitty/blob/main/docs/threat-model.md).

---

<div align="center">
<sub>MIT · <a href="https://github.com/ahmadjehad2000/scriptkitty/blob/main/SECURITY.md">Security policy</a> · <a href="https://github.com/ahmadjehad2000/scriptkitty/blob/main/CHANGELOG.md">Changelog</a> · made by a cat who reads lockfiles so you don't have to 🐾</sub>
</div>
