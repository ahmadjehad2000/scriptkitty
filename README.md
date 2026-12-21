<div align="center">

# 🐱 scriptkitty

**Your allowlist trusts the name. scriptkitty checks the code.**

A lockfile-only drift guard for install scripts.<br>
It never installs anything and never runs package code.

`npm` · `pnpm` · `Yarn 1` · `Yarn Berry` · `Bun` &nbsp;—&nbsp; MIT · one runtime dependency

</div>

---

## The gap

npm 12 and pnpm 11 finally block install scripts by default. 🎉
But the allowlists they ship are **name-based**: `"esbuild": true`.

So when a package you already approved gets hijacked and ships this in a patch release:

```diff
  "scripts": {
-   "postinstall": "node install.js"
+   "preinstall":  "node setup_bun.js"
  }
```

…your package manager runs it. The name is still on the list.

That's the Shai-Hulud playbook: compromise a **trusted** package. The real payload lived in the file the script launched, not in the script line.

## The fix

scriptkitty pins every approval to a **SHA-256 of the install scripts *and* the files they launch**, read from the integrity-verified tarball.

Change one byte of `setup_bun.js` and the approval is void. A version bump with identical install code passes silently.

```text
🐱 412 deps · 6 run install scripts · 1 changed since approval (@kitty-fixture/hairball 1.0.0→1.0.1) · 0 new · 0 unverifiable
```

One line when all is well, loud when it isn't.

## What it flags on every PR

| Finding | Meaning |
|---|---|
| `CHANGED_APPROVED` | An approved package's install-time code changed |
| `NEW_SCRIPTED` | A new dependency brings an install script |
| `UNVERIFIABLE` | git / tarball / file / patched source, or a fetch scriptkitty can't vouch for |
| `PENDING` | Scripted package that nobody has reviewed yet |

It is **report-only by default**. Failing the build is opt-in with `--fail-on`.

## Quickstart

> ⚠️ **Pre-release.** Not on npm yet, so run it from source:

```bash
git clone https://github.com/ahmadjehad2000/scriptkitty && cd scriptkitty
npm ci --ignore-scripts && npm run build
```

Then, in your project:

```bash
node /path/to/scriptkitty/bin/scriptkitty.js init        # adopt your existing approvals as pins
node /path/to/scriptkitty/bin/scriptkitty.js check --base origin/main --fail-on
node /path/to/scriptkitty/bin/scriptkitty.js approve @kitty-fixture/hairball --note "reviewed setup.js"
```

Pins live in one reviewable file, `scriptkitty.lock.json`. Guard it with CODEOWNERS.

Other commands: `revoke`, `explain <pkg>` (shows the scripts, the launched files, and the digest vs the pin) and `--format json`.

**Exit codes:** `0` ok · `1` policy failure · `2` usage/config error · `3` analysis incomplete under `--fail-on`

## Built paranoid

- **Lockfiles are hostile input.** Every parser is strict and linear-time, and is differential-tested against the real package manager: Yarn 1.22, Yarn 4.19 and Bun 1.4 run in the test suite. When the two disagree, scriptkitty refuses instead of guessing.
- **It verifies what actually gets installed.** It checks the registry your package manager really uses and the lockfile integrity, and flags committed caches and redirected stores.
- **Minimal footprint.** One runtime dependency (`yaml`), no CLI framework, and a hand-written tar reader fuzzed against node-tar.

## Threat model: what it does *not* catch

- Code loaded *by* the launched file (`require('./lib/x')`), runtime code, and bundler or test plugins. This is not malware analysis.
- Compromises that already existed when you ran `init`, because it inherits trust from your current approvals.
- Installs that are not frozen. Use `npm ci`, `--frozen-lockfile` or `--immutable`. Otherwise the package manager may re-resolve past the lockfile.
- A PR that edits both the lockfile **and** `scriptkitty.lock.json`. Use CODEOWNERS on the pin file.
- Network use: it fetches manifests and tarballs from your configured registry, and sends auth only to the matching host. Run `--offline` to use the cache only.

## Roadmap

Deno · GitHub Action (fork-safe two-stage PR comment) · GitLab CI · pre-commit hook · SARIF / Code Quality output · standalone binaries · npm release

---

<div align="center">
<sub>MIT · <a href="SECURITY.md">Security policy</a> · made by a cat who reads lockfiles so you don't have to 🐾</sub>
</div>
