# scriptkitty Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A lockfile-only CLI + CI integrations that pin install-script approvals to a content digest and report new or changed install-time code on every PR, across npm, pnpm, Yarn classic, Yarn Berry, Bun and Deno.

**Architecture:** Pure core (`model`, `hash`, `launch`, `pins`, `diff`, `policy`) fed by per-PM lockfile adapters and approval readers, plus an integrity-verifying registry client that fingerprints scripted packages (script text + launched files from the tarball). One `runCheck()` engine produces a versioned `Report`; reporters render text/JSON/markdown/SARIF/GitLab; CLI, GitHub Action and GitLab job are thin shells over it.

**Tech Stack:** TypeScript (strict, ESM), Node ≥20 builtins + global `fetch`, runtime dep `yaml` only; dev: `typescript`, `vitest`, `fast-check`, `@types/node`; Bun for bundling (`bun build`) and `--compile` binaries.

**Spec:** `docs/superpowers/specs/2026-12-21-scriptkitty-design.md`

## Global Constraints

- Package name `scriptkitty` (npm 404 as of 2026-12-21), version `0.1.0`, bin `scriptkitty`, MIT.
- Runtime dependencies: exactly `yaml`. Anything else needed at runtime is hand-written in `src/`.
- Never install, never execute package code. Only child process ever spawned: `git`.
- Node `>=20`; code must run unmodified on Bun 1.x and Deno 2.x (only `node:fs/promises`, `node:path`, `node:crypto`, `node:zlib`, `node:child_process`, `node:os`, `node:url`, global `fetch`).
- Default is report-only (exit 0). `--fail-on` default set when given bare: `changed,new,unverifiable`. Exit codes: 0 ok · 1 policy failure · 2 usage/config error · 3 incomplete analysis while `--fail-on` active.
- Pin file: `scriptkitty.lock.json` at the root next to the lockfile; deterministic output (sorted keys, 2-space, trailing `\n`).
- Report JSON `schemaVersion: 1`.
- Test fixtures: package names only under `@kitty-fixture/*`; no real tokens; fake tokens literally `fake-token-*`.
- Every GitHub Action `uses:` pinned by full 40-char SHA with a `# vX.Y.Z` comment; resolve with `git ls-remote --tags https://github.com/<owner>/<repo>`. Workflow default `permissions: {}`.
- Commits: identity already configured repo-locally (`ahmadjehad2000 <94564758+ahmadjehad2000@users.noreply.github.com>`); every message ends with the two trailers:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` / `Claude-Session: https://claude.ai/code/session_011CrhRcA8rEY68NC2YzJj8H`. Push only to `claude/epic-cerf-nq9sr9`.
- Repo `.npmrc`: `ignore-scripts=true` (our own devDeps, e.g. esbuild via vitest, must not run scripts on our machines either).
- Cat theme light: one emoji 🐱 in the summary line and README mascot; no puns in error messages.

## Review Focus

1. **Same name, two versions, one gains a script** (workspaces / nested deps): only the version that changed is flagged; the finding names that exact version and the lockfile path. → test in Task 10 (`multiple-versions` scenario).
2. **Private registry with missing auth env var** (`//npm.corp/:_authToken=${NPM_TOKEN}` unset): `INCOMPLETE` with a message naming the variable, never a crash, never the token value in output; token sent only to the matching host. → tests in Task 5 and Task 6.
3. **CRLF lockfiles / Windows paths**: identical digest on Windows and Linux for the same package. → test in Task 2 (canonicalisation) and CI matrix includes `windows-latest`.
4. **Hostile tarball** (`../` entries, absolute paths, symlinks, 2 GB declared size, truncated gzip): bounded, no file escapes, `INCOMPLETE` not crash. → fuzz + unit tests in Task 4.
5. **Shallow clone base ref** (`actions/checkout` default `fetch-depth: 1`, base SHA absent): exit 2 with "base ref <sha> not found; use fetch-depth: 0", never a silent "no base" diff that floods NEW_SCRIPTED. → test in Task 11.

---

## File Structure

```
package.json tsconfig.json vitest.config.ts .npmrc .gitignore .editorconfig LICENSE SECURITY.md CODEOWNERS
scriptkitty.lock.json                  # dogfood pins for our own devDeps (Task 24)
bin/scriptkitty.js                     # #!/usr/bin/env node → import('../dist/cli.js').main(...)
src/
  version.ts                           # export const VERSION = '0.1.0'
  core/model.ts                        # all shared types
  core/canonical.ts                    # canonicalJson, sha256Hex, normalizeEol
  core/hash.ts                         # extractInstallScripts, computeFingerprint
  core/launch.ts                       # launchTargets
  core/pins.ts                         # pin file read/write/query
  core/diff.ts                         # diff() pure
  core/policy.ts                       # parseFailOn, exitCode
  core/fingerprinter.ts                # analyzePackage (registry-aware)
  core/engine.ts                       # runCheck, runInit
  lockfiles/types.ts detect.ts npm.ts pnpm.ts yarn-classic.ts yarn-berry.ts bun.ts deno.ts
  approvals/types.ts npm.ts pnpm.ts yarn.ts bun.ts deno.ts index.ts
  registry/config.ts integrity.ts tar.ts cache.ts client.ts
  report/text.ts json.ts markdown.ts sarif.ts gitlab.ts validate.ts
  integrations/github.ts gitlab.ts
  util/git.ts jsonc.ts lines.ts fsread.ts
  cli.ts
action/action.yml action/src/main.ts action/dist/index.js
ci/gitlab/scriptkitty.gitlab-ci.yml .pre-commit-hooks.yaml
schema/report.v1.json
test/helpers/tar-write.ts test/fake-registry/server.ts test/scenarios.ts
test/unit/**.test.ts test/fuzz/**.test.ts test/fixtures/<pm>/... test/conformance/{run.ts,golden/}
docs/{github-action.md,gitlab.md,pre-commit.md,runtimes.md}  demo/demo.tape demo/fixture/
.github/workflows/{ci,runtimes,conformance,action-e2e,dist-check,dogfood,codeql,release}.yml
.github/workflows/examples/{scriptkitty-analyze.yml,scriptkitty-comment.yml}   # copy-paste recipes, also used by e2e
```

Deviation from spec, recorded: the base/head *scenario* matrix is hand-written for npm only (diff logic is PM-agnostic after parsing); every other PM gets one hand-written adapter fixture covering all source kinds, plus real-PM-generated lockfiles for the scenarios in the conformance job (Task 19).

---

### Task 1: Scaffold, hygiene, CI skeleton

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.npmrc`, `.gitignore`, `.editorconfig`, `LICENSE`, `SECURITY.md`, `CODEOWNERS`, `src/version.ts`, `src/cli.ts` (stub), `bin/scriptkitty.js`, `.github/workflows/ci.yml`
- Test: `test/unit/cli-smoke.test.ts`

**Interfaces:**
- Produces: `main(argv: string[], io?: Io): Promise<number>` in `src/cli.ts` where `interface Io { stdout(s: string): void; stderr(s: string): void; cwd: string; env: Record<string, string | undefined> }`; `VERSION` in `src/version.ts`.

- [ ] **Step 1:** `package.json`: `"type":"module"`, `"engines":{"node":">=20"}`, `"bin":{"scriptkitty":"bin/scriptkitty.js"}`, `"files":["bin","dist","schema"]`, `"dependencies":{"yaml":"<latest 2.x exact>"}`, scripts `build: tsc -p .`, `typecheck: tsc --noEmit`, `test: vitest run`, `bundle:action: bun build action/src/main.ts --target=node --outfile action/dist/index.js --minify-syntax`. All versions exact (no `^`). `.npmrc` with `ignore-scripts=true` and `save-exact=true`. tsconfig: `strict`, `noUncheckedIndexedAccess`, `module`/`moduleResolution` `NodeNext`, `outDir dist`, `rootDir src`.
- [ ] **Step 2: Write failing test** `cli-smoke.test.ts`: `main(['--version'], io)` returns `0` and stdout is `0.1.0\n`; `main(['bogus'], io)` returns `2` and stderr contains `unknown command`.
- [ ] **Step 3:** Run `npx vitest run test/unit/cli-smoke.test.ts` → FAIL (module not found).
- [ ] **Step 4:** Implement stub `main` (only `--version`, `--help`, unknown → 2).
- [ ] **Step 5:** Run → PASS; `npm run typecheck` clean.
- [ ] **Step 6:** `SECURITY.md` (report via GitHub private vulnerability reporting; supported = latest minor; scope includes parser DoS and false-negative bypasses). `CODEOWNERS`: `* @ahmadjehad2000` and `/scriptkitty.lock.json @ahmadjehad2000`. LICENSE MIT, `Copyright (c) 2026 ahmadjehad2000`.
- [ ] **Step 7:** `ci.yml`: on push/pull_request; `permissions: {}` top-level, job `contents: read`; matrix `os: [ubuntu-latest, windows-latest]` × `node: [20, 22, 24]`; steps checkout (`persist-credentials: false`), setup-node, `npm ci`, typecheck, test. SHAs resolved via `git ls-remote`.
- [ ] **Step 8:** Commit `chore: scaffold scriptkitty`.

### Task 2: Model, canonical hashing, fingerprint

**Files:**
- Create: `src/core/model.ts`, `src/core/canonical.ts`, `src/core/hash.ts`
- Test: `test/unit/hash.test.ts`

**Interfaces:**
- Produces (model.ts):
  - `type PmId = 'npm'|'pnpm'|'yarn-classic'|'yarn-berry'|'bun'|'deno'`
  - `type Source = 'registry'|'git'|'tarball'|'file'|'link'|'workspace'`
  - `interface ResolvedPackage { name: string; version: string; source: Source; resolved?: string; integrity?: string; commit?: string; hasInstallScript: boolean | 'unknown'; lockfile: string; line?: number }`
  - `type ScriptName = 'preinstall'|'install'|'postinstall'`; `const SCRIPT_NAMES: readonly ScriptName[]`
  - `interface ScriptFingerprint { hashVersion: 1; scripts: Partial<Record<ScriptName,string>>; launched: Record<string,string>; opaque: boolean; digest: string }` (`launched` values: sha256 hex or the literal `"missing"`)
  - `interface Analyzed { pkg: ResolvedPackage; scripted: boolean | 'unknown'; fp?: ScriptFingerprint; incomplete?: string }`
  - `type FindingKind = 'CHANGED_APPROVED'|'NEW_SCRIPTED'|'UNVERIFIABLE'|'PENDING'|'PM_APPROVED_UNPINNED'|'STALE_PIN'|'INCOMPLETE'`; `type Severity = 'high'|'warn'|'info'`; `const SEVERITY: Record<FindingKind,Severity>` = high for CHANGED_APPROVED/NEW_SCRIPTED/UNVERIFIABLE, warn for PENDING/INCOMPLETE, info for PM_APPROVED_UNPINNED/STALE_PIN
  - `interface Finding { kind: FindingKind; severity: Severity; name: string; version?: string; fromVersion?: string; lockfile?: string; line?: number; detail: string; digest?: string; opaque?: boolean }`
  - `interface PmApproval { name: string; pm: PmId; via: string }` (`via` e.g. `package.json#allowScripts`)
  - `class UsageError extends Error {}` (CLI maps it to exit 2)
  - `interface Report { schemaVersion: 1; tool: { name: 'scriptkitty'; version: string }; lockfiles: { path: string; pm: PmId }[]; summary: { deps: number; scripted: number; changed: number; new: number; unverifiable: number; pending: number; incomplete: number }; findings: Finding[] }`
- Produces (canonical.ts): `normalizeEol(s: string): string`, `canonicalJson(v: unknown): string` (sorted keys, no whitespace), `sha256Hex(data: string | Uint8Array): string`.
- Produces (hash.ts): `extractInstallScripts(manifest: { scripts?: Record<string,string>; gypfile?: boolean }, hasBindingGyp?: boolean): Partial<Record<ScriptName,string>>`; `computeFingerprint(scripts: Partial<Record<ScriptName,string>>, files: Record<string, Uint8Array | undefined>, opaque: boolean): ScriptFingerprint`.

- [ ] **Step 1: Write failing tests:**
  - `extractInstallScripts({scripts:{postinstall:'node x.js', test:'jest'}})` → `{postinstall:'node x.js'}`.
  - `extractInstallScripts({gypfile:true})` → `{install:'node-gyp rebuild'}`; with an existing `install` or `preinstall` the implicit one is NOT added.
  - Digest stability: same inputs with keys in different insertion order → same digest; `'node x.js\r\n'` vs `'node x.js\n'` → same digest; file path `lib\\x.js` vs `lib/x.js` → same digest.
  - File content change → different digest; `files['a.js']=undefined` → `launched['a.js']==='missing'`.
  - `opaque` flag change alone → different digest.
  - Golden: `computeFingerprint({postinstall:'node setup.js'}, {'setup.js': utf8('x')}, false).digest` equals a value you record on first green run and hard-code (guards accidental hash-format changes; bump `hashVersion` if it ever must change).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Digest = `sha256Hex(canonicalJson({v:1, scripts: eol-normalized, launched: {posixPath: hexOrMissing}, opaque}))`. File content hashed raw (no EOL normalisation — tarball bytes are platform-independent).
- [ ] **Step 4:** Run → PASS. Commit `feat(core): model and script fingerprint`.

### Task 3: Launched-file extraction

**Files:** Create `src/core/launch.ts`; Test `test/unit/launch.test.ts`

**Interfaces:**
- Produces: `launchTargets(scripts: Partial<Record<ScriptName,string>>): { paths: string[]; opaque: boolean }` — paths are posix, normalized, relative to package root, deduped, sorted.

- [ ] **Step 1: Write failing table test** (input script → expected):
  - `node setup_bun.js` → `{paths:['setup_bun.js'], opaque:false}`
  - `node ./scripts/install.cjs --foo` → `['scripts/install.cjs']`
  - `bun x.ts`, `deno run -A x.ts`, `sh ./i.sh`, `bash i.sh`, `tsx a.ts`, `ts-node a.ts`, `./run.sh` → that file
  - `node-gyp rebuild` → `['binding.gyp']`
  - `node a.js && node b.js; sh c.sh` → `['a.js','b.js','c.sh']`
  - `node ../evil.js`, `node /etc/x.js` → `{paths:[], opaque:true}`
  - `node -e "require('x')"`, `curl x | sh`, `$(foo)`, `npx some-pkg`, `make` → opaque true
  - `node install.js || true` → `['install.js']` (`||` treated as separator)
  - `echo hi` (pure builtin no file) → `{paths:[], opaque:false}`; allowlist of harmless no-file commands: `echo`, `true`, `exit 0`, `node-gyp-build` (→ opaque? NO: `node-gyp-build` loads prebuilt or runs node-gyp → map to `['binding.gyp']`, opaque false), `prebuild-install` → opaque true.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement: split on `&&`, `||`, `;`; any of `| ` `` ` `` `$(` `>` `<` → opaque for the whole script; tokenize by whitespace honoring simple quotes; first token selects a rule; skip leading flags (`-A`, `--x=y`, `run`) for runtime commands; reject absolute or `..`-escaping paths (opaque).
- [ ] **Step 4:** PASS. Commit `feat(core): launched-file extraction`.

### Task 4: SRI integrity and safe tar.gz reader

**Files:** Create `src/registry/integrity.ts`, `src/registry/tar.ts`, `test/helpers/tar-write.ts`; Test `test/unit/tar.test.ts`, `test/fuzz/tar.fuzz.test.ts`

**Interfaces:**
- Produces: `verifySri(bytes: Uint8Array, sri: string): boolean` (supports sha512/sha384/sha256/sha1; multiple space-separated hashes → strongest algorithm present must match); `readTarGz(gz: Uint8Array, wanted: ReadonlySet<string>, limits?: { maxEntryBytes: number; maxTotalBytes: number }): Map<string, Uint8Array>` (defaults 10 MiB / 200 MiB; strips first path segment, e.g. `package/`; returns only wanted posix paths; throws `TarError` on limit breach or corrupt data).
- Produces (test helper): `writeTarGz(files: Record<string, string | Uint8Array>, opts?: { prefix?: string; extraEntries?: RawEntry[] }): Uint8Array`.

- [ ] **Step 1: Failing tests:** round-trip via `writeTarGz` for wanted subset; long name via GNU `L` and pax `path`; entries `../x`, `/abs`, symlink typeflag `2` → never returned even if "wanted"; declared size 2 GiB → `TarError`; truncated gzip → `TarError`; `verifySri` true/false, `sha1-` only accepted when it's the only algorithm present.
- [ ] **Step 2:** Fuzz (fast-check, 500 runs): random byte arrays and mutated valid tarballs → `readTarGz` either returns a Map or throws `TarError`, never other exceptions, never a key containing `..` or starting with `/`.
- [ ] **Step 3:** FAIL → implement (`zlib.gunzipSync` with `maxOutputLength: maxTotalBytes`; 512-byte header walk; checksum verify) → PASS.
- [ ] **Step 4:** Commit `feat(registry): SRI verify and bounded tar reader`.

### Task 5: Registry configuration (.npmrc / .yarnrc.yml / env)

**Files:** Create `src/registry/config.ts`; Test `test/unit/registry-config.test.ts`

**Interfaces:**
- Produces: `interface RegistryConfig { registryFor(name: string): string; authHeaderFor(url: string): string | undefined; missingEnv: string[] }`; `loadRegistryConfig(opts: { files: { npmrc?: string[]; yarnrc?: string }; env: Record<string,string|undefined>; override?: string }): RegistryConfig`. `files.npmrc` = contents in precedence order (project, then user `~/.npmrc`).
- Precedence: `override` (`--registry`) > `NPM_CONFIG_REGISTRY` / `npm_config_registry` > project `.npmrc` > `.yarnrc.yml npmRegistryServer` > user `.npmrc` > `https://registry.npmjs.org/`. Scoped: `@scope:registry=` and yarnrc `npmScopes.<scope>.npmRegistryServer`.
- Auth: `//host/path/:_authToken=` → `Bearer`; `:_auth=` → `Basic`; yarnrc `npmAuthToken`. Matched by longest `//host/path/` prefix of the request URL. `${VAR}` expansion; unset var → recorded in `missingEnv`, no header.

- [ ] **Step 1: Failing tests:** default registry; scoped registry; env override; `${NPM_TOKEN}` expansion with `fake-token-1`; unset var → `missingEnv: ['NPM_TOKEN']` and `authHeaderFor` undefined; token for `//npm.corp/` is NOT returned for `https://registry.npmjs.org/x`; comments (`#`, `;`) and blank lines ignored; registry URL always ends in `/`.
- [ ] **Step 2:** FAIL → implement → PASS. Add a fast-check fuzz in `test/fuzz/npmrc.fuzz.test.ts` (no throw on arbitrary text).
- [ ] **Step 3:** Commit `feat(registry): npmrc/yarnrc config`.

### Task 6: Registry client, cache, fake registry

**Files:** Create `src/registry/cache.ts`, `src/registry/client.ts`, `test/fake-registry/server.ts`; Test `test/unit/registry-client.test.ts`

**Interfaces:**
- Produces: `interface Manifest { name: string; version: string; scripts?: Record<string,string>; gypfile?: boolean; dist?: { tarball: string; integrity?: string } }`
- `interface RegistryClient { manifest(name: string, version: string): Promise<Manifest>; tarball(url: string, integrity: string | undefined): Promise<Uint8Array> }`
- `createRegistryClient(cfg: RegistryConfig, opts?: { fetch?: typeof fetch; cache?: Cache; concurrency?: number; retries?: number; offline?: boolean }): RegistryClient` — concurrency default 8, retries 3 on 429/5xx with backoff 200ms·2^n (honor `Retry-After`), `offline` → only cache, else `RegistryError('offline')`.
- `class RegistryError extends Error { code: 'offline'|'not-found'|'auth'|'integrity'|'network' }`
- `interface Cache { get(key: string): Promise<Uint8Array|undefined>; put(key: string, data: Uint8Array): Promise<void> }`; `createFsCache(dir: string): Cache` (default dir `$XDG_CACHE_HOME/scriptkitty` or `~/.cache/scriptkitty`; key → `sha256Hex(key)` filename). Tarballs cached by integrity; manifests by `registry|name|version`.
- Test helper: `startFakeRegistry(pkgs: FakePkg[], opts?: { failFirst?: number; status?: number; requireToken?: string }): Promise<{ url: string; requests: string[]; close(): Promise<void> }>` where `interface FakePkg { name: string; version: string; scripts?: Record<string,string>; gypfile?: boolean; files: Record<string,string>; corruptTarball?: boolean }`. Serves packument `GET /<name>`, version manifest `GET /<name>/<version>`, tarball `GET /-/<file>.tgz` with real sha512 integrity.

- [ ] **Step 1: Failing tests:** manifest fetch for scoped name (URL-encodes `@scope%2fname`); tarball verified; `corruptTarball` → `RegistryError code 'integrity'`; `failFirst: 2` with 503 → succeeds on retry; 401 → `code 'auth'`; `Authorization` header sent only when hosts match; second identical call served from cache (request count unchanged); `offline:true` with warm cache works, cold → `code 'offline'`.
- [ ] **Step 2:** FAIL → implement → PASS. Commit `feat(registry): client, cache, fake registry`.

### Task 7: Fingerprinter

**Files:** Create `src/core/fingerprinter.ts`; Test `test/unit/fingerprinter.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 4, 6.
- Produces: `analyzePackage(pkg: ResolvedPackage, client: RegistryClient): Promise<Analyzed>`.
  Rules: non-registry source → `{scripted: 'unknown'}` (no network). `hasInstallScript === false` → `{scripted:false}` (no network). Else fetch manifest → `extractInstallScripts`; none → `{scripted:false}`; else `launchTargets`; if paths non-empty fetch tarball (integrity from lockfile, falling back to manifest `dist.integrity`; if neither → incomplete `no integrity`), `readTarGz`, `computeFingerprint`. Any `RegistryError`/`TarError` → `{scripted: pkg.hasInstallScript, incomplete: '<code>: <message>'}`.
- `analyzeAll(pkgs: ResolvedPackage[], client: RegistryClient, filter: (p: ResolvedPackage) => boolean): Promise<Map<string, Analyzed>>` keyed `name@version`; dedupes identical name@version.

- [ ] **Step 1: Failing tests** with fake registry: `node setup.js` package fingerprint includes `setup.js` hash; two versions with identical script text but different `setup.js` → different digests (the Shai-Hulud 2.0 case); `hasInstallScript:false` makes zero requests; `git` source makes zero requests; corrupt tarball → `incomplete` starts with `integrity:`.
- [ ] **Step 2:** FAIL → implement → PASS. Commit `feat(core): package fingerprinter`.

### Task 8: Pin file

**Files:** Create `src/core/pins.ts`; Test `test/unit/pins.test.ts`

**Interfaces:**
- Produces:
  - `interface PinFile { version: 1; registry: Record<string, PinEntry[]>; sources: Record<string, SourcePin> }`; `interface PinEntry { digest: string; firstVersion: string; approvedAt: string; note?: string; opaque?: boolean }`; `interface SourcePin { source: Source; ref: string }` (`ref` = commit SHA or integrity).
  - `PIN_FILENAME = 'scriptkitty.lock.json'`
  - `emptyPins(): PinFile`; `parsePins(text: string): PinFile` (throws `PinFileError` with path-free message on bad shape/unknown version); `serializePins(p: PinFile): string`
  - `isDigestPinned(p: PinFile, name: string, digest: string): boolean`; `isSourcePinned(p: PinFile, pkg: ResolvedPackage): boolean`; `hasPin(p: PinFile, name: string): boolean`
  - `addPin(p: PinFile, a: Analyzed, now: Date, note?: string): PinFile` (registry → append digest if absent; non-registry → set source pin from `commit ?? integrity ?? resolved`); `revokePins(p: PinFile, name: string): PinFile`.

- [ ] **Step 1: Failing tests:** serialize is byte-stable regardless of insertion order and ends in `\n`; parse(serialize(x)) deep-equals x; adding the same digest twice is a no-op; second digest appends; `version: 2` → `PinFileError`; source pin matches only exact commit.
- [ ] **Step 2:** FAIL → implement → PASS. Commit `feat(core): pin file`.

### Task 9: Diff and policy

**Files:** Create `src/core/diff.ts`, `src/core/policy.ts`; Test `test/unit/diff.test.ts`, `test/unit/policy.test.ts`

**Interfaces:**
- Produces: `diff(input: { head: Analyzed[]; base?: Analyzed[]; pins: PinFile; pmApprovals: PmApproval[] }): Finding[]` (pure, sorted by severity then name then version);
  `parseFailOn(s: string | true | undefined): Set<FindingKind>` (`undefined`/`'none'` → empty; `true`/`''` → default `{CHANGED_APPROVED, NEW_SCRIPTED, UNVERIFIABLE}`; tokens `changed|new|unverifiable|pending|incomplete`; `any` → all high+warn kinds; unknown token → throws `UsageError`);
  `exitCode(findings: Finding[], failOn: Set<FindingKind>): 0 | 1 | 3`.
- Rules (registry packages, per head `Analyzed` with `scripted===true` or with a fp):
  - approved = `hasPin(name)` or name in `pmApprovals`.
  - approved & has pin & fp & `!isDigestPinned` → `CHANGED_APPROVED` (detail lists which of scripts/launched changed vs the newest pinned entry when available).
  - approved by PM only (no pin) → compare with base Analyzed of same name: digest differs or base unscripted → `CHANGED_APPROVED`; same → `PM_APPROVED_UNPINNED`.
  - not approved & name not scripted in base (or no base) → `NEW_SCRIPTED`; with base and already scripted there → `PENDING`. **When `base` is undefined, unapproved scripted packages are `PENDING`, not `NEW_SCRIPTED`** (standalone `check` must not flood).
  - non-registry source & `!isSourcePinned` → `UNVERIFIABLE`.
  - `incomplete` → `INCOMPLETE` (and no other finding for that package).
  - pin name absent from head → `STALE_PIN`.
  - fp.opaque → add `opaque: true` and detail suffix `launched files unknown`.
- `exitCode`: 1 if any finding kind ∈ failOn; else 3 if failOn non-empty and any `INCOMPLETE`; else 0.

- [ ] **Step 1: Failing truth-table tests**, one per rule above, plus: version bump with identical digest and a pin → zero findings (`bump-no-change`); pinned package gains a script previously absent → `CHANGED_APPROVED`; two versions of same name, only one digest unpinned → exactly one finding with that version (Review Focus 1); `exitCode` cases: report-only always 0; INCOMPLETE + failOn → 3; NEW + INCOMPLETE + failOn → 1; PENDING with default failOn → 0.
- [ ] **Step 2:** FAIL → implement → PASS. Commit `feat(core): diff and fail policy`.

### Task 10: Lockfile adapter contract, detection, npm adapter + approvals

**Files:** Create `src/lockfiles/types.ts`, `src/lockfiles/detect.ts`, `src/lockfiles/npm.ts`, `src/approvals/types.ts`, `src/approvals/npm.ts`, `src/approvals/index.ts`, `src/util/lines.ts`, `src/util/fsread.ts`, `test/fixtures/npm/adapter/package-lock.json`, `test/fixtures/npm/adapter/package.json`; Test `test/unit/lockfile-npm.test.ts`, `test/unit/detect.test.ts`

**Interfaces:**
- Produces:
  - `interface LockfileAdapter { pm: PmId; filenames: readonly string[]; parse(content: string, lockfilePath: string): ResolvedPackage[] }`; `class LockfileError extends Error {}`
  - `type ReadFile = (relPath: string) => Promise<string | undefined>`; `fsReader(root: string): ReadFile` (in `util/fsread.ts`).
  - `detectLockfiles(read: ReadFile): Promise<{ path: string; adapter: LockfileAdapter; content: string }[]>` — checks `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock` (classic vs berry by `__metadata:`), `bun.lock`, `deno.lock`; `bun.lockb` alone → `LockfileError` whose message contains `bun install --save-text-lockfile`.
  - `interface ApprovalReader { pm: PmId; read(read: ReadFile): Promise<PmApproval[]> }`; `readApprovals(pms: PmId[], read: ReadFile): Promise<PmApproval[]>` in `approvals/index.ts`.
  - `lineOf(content: string, needle: string): number | undefined` (1-based).
- npm: `packages` map of lockfile v2/v3 (`lockfileVersion` 1 → `LockfileError` "regenerate with npm ≥7"); name = `name` field or last `node_modules/` segment; skip root `""`; `link: true` → `link`; `resolved` starting `git+`/`github:` → `git` (commit = text after `#`); `file:` → `file`; `http(s)` not on registry tarball path pattern `/-/` → `tarball`; workspace entries (no `node_modules/`) → `workspace`; `hasInstallScript` → `true` else `false`; `line` = `lineOf(content, '"node_modules/<path>"')`.
- npm approvals: `package.json#allowScripts` — accept object `{ "<name>": true }` and keys `"<name>@<version>"` (strip version); `false` values ignored; `via: 'package.json#allowScripts'`. **Before implementing, open https://docs.npmjs.com/cli/v12/commands/npm-approve-scripts/ and the `allowScripts` config doc; record the verified shape in a `// spec:` comment and adjust parsing.**

- [ ] **Step 1:** Hand-write `test/fixtures/npm/adapter/package-lock.json` (v3) containing: scripted registry pkg, unscripted pkg, same name at two versions (`node_modules/@kitty-fixture/a` and `node_modules/@kitty-fixture/b/node_modules/@kitty-fixture/a`), git dep, file dep, workspace, link.
- [ ] **Step 2: Failing tests:** parse yields expected `ResolvedPackage[]` (assert by `toEqual` on a sorted projection); v1 → `LockfileError`; CRLF copy of the fixture parses identically; detect picks npm; detect on `bun.lockb` only → error text; approvals parse both key shapes.
- [ ] **Step 3:** FAIL → implement → PASS. Commit `feat(npm): lockfile adapter, detection, allowScripts reader`.

### Task 11: Git base reader and engine (`runCheck`, `runInit`)

**Files:** Create `src/util/git.ts`, `src/core/engine.ts`, `test/scenarios.ts`, `test/fixtures/npm/<scenario>/{base,head}/{package.json,package-lock.json,scriptkitty.lock.json?}`; Test `test/unit/engine.test.ts`, `test/unit/git.test.ts`

**Interfaces:**
- Produces: `gitReader(cwd: string, ref: string): ReadFile` (uses `execFile('git', ['show', `${ref}:./${rel}`])`; "does not exist"/"exists on disk, but not in" → `undefined`; unknown revision → throws `UsageError('base ref <ref> not found; in CI use actions/checkout with fetch-depth: 0')`). (`UsageError` from Task 2.)
- `interface CheckOptions { head: ReadFile; base?: ReadFile; client: RegistryClient; lockfile?: string }`
- `runCheck(o: CheckOptions): Promise<Report>` — detect lockfiles on head (filter by `lockfile` if given); parse; approvals for detected PMs (head); pins from head `scriptkitty.lock.json` (absent → `emptyPins()`); base parse (same lockfile path) if `base`; analyze head packages that are scripted/unknown/non-registry, plus base packages needed for PM-only comparisons; `diff`; build `summary` (`deps` = unique name@version count; `scripted` = analyzed with scripted true).
- `runInit(o: { head: ReadFile; client: RegistryClient; now: Date }): Promise<{ pins: PinFile; pending: Analyzed[] }>` — pins every scripted package approved by PM config; others returned as pending.
- `test/scenarios.ts`: `SCENARIOS: Record<ScenarioName, { registry: FakePkg[]; base: Dep[]; head: Dep[]; pins?: string[]; expected: Pick<Finding,'kind'|'name'|'version'>[] }>` for `bump-adds-postinstall`, `approved-script-changed`, `approved-launched-file-changed`, `bump-no-change`, `git-dep`, `workspaces`, `multiple-versions` — shared by Task 11 and Task 19.

- [ ] **Step 1:** Write the npm scenario fixtures (lockfile integrity values must match what `startFakeRegistry` produces: compute them in a small `test/fixtures/regen.ts` script and commit its output; scenario tests rewrite `resolved` host to the fake registry URL at load time).
- [ ] **Step 2: Failing tests:** each scenario → expected findings exactly; `git.test.ts` in a temp repo: file at ref read; missing file → undefined; bogus ref → `UsageError` with `fetch-depth: 0` text (Review Focus 5); `runInit` pins PM-approved, lists others.
- [ ] **Step 3:** FAIL → implement → PASS. Commit `feat(core): engine and git base reader`.

### Task 12: Text, JSON, markdown reporters + report validator

**Files:** Create `src/report/text.ts`, `src/report/json.ts`, `src/report/markdown.ts`, `src/report/validate.ts`, `schema/report.v1.json`; Test `test/unit/report.test.ts`

**Interfaces:**
- Produces: `renderText(r: Report, o: { color: boolean }): string`; `renderJson(r: Report): string`; `renderMarkdown(r: Report, o?: { pinFileChanged?: boolean }): string` (starts with `<!-- scriptkitty -->`); `escapeMd(s: string): string`; `validateReport(x: unknown): Report` (throws `UsageError` on any shape mismatch; hand-written, mirrors `schema/report.v1.json`).
- Summary line exact format: `🐱 {deps} deps · {scripted} run install scripts · {changed} changed since approval{ (first changed name from→to)} · {new} new · {unverifiable} unverifiable`; then one line per finding `{SEVERITY} {KIND} {name}@{version}{ (from {fromVersion})} — {detail}`; color only when `o.color`.

- [ ] **Step 1: Failing tests:** snapshot of each renderer on a fixed report; `escapeMd` neutralizes `` ` * _ [ ] < > | `` and `@mentions` (insert zero-width joiner after `@`) and newlines; markdown with `pinFileChanged` shows a ⚠️ line "scriptkitty.lock.json changed in this PR — review approvals"; `validateReport(JSON.parse(renderJson(r)))` round-trips; extra/missing field → throws.
- [ ] **Step 2:** FAIL → implement → PASS. Commit `feat(report): text, json, markdown, validator`.

### Task 13: CLI commands

**Files:** Modify `src/cli.ts`; Create `bin/scriptkitty.js`; Test `test/unit/cli.test.ts`

**Interfaces:**
- Consumes: Tasks 5–12.
- Commands/flags exactly as spec: `check [--base <ref>] [--base-lockfile <path>] [--format text|json|sarif|gitlab] [--fail-on[=list]] [--offline] [--lockfile <p>] [--registry <url>] [--output <file>]`, `init`, `approve <pkg...> [--note <s>]`, `revoke <pkg...>`, `explain <pkg>`, `--version`, `--help`. `--base-lockfile` → a `ReadFile` returning that file's content for the detected lockfile path and `undefined` otherwise.
- Color when `stdout` is a TTY and `NO_COLOR` unset (`io.isTTY?: boolean`).
- `approve` with name not scripted in lockfile → exit 2 "not an install-script package"; approving an `opaque` fingerprint prints a warning.
- Errors: `UsageError`/`LockfileError`/`PinFileError` → stderr message, exit 2; anything else → "internal error" + exit 2 (stack only with `SCRIPTKITTY_DEBUG=1`). Missing auth env vars from `RegistryConfig.missingEnv` → one stderr warning line naming them.

- [ ] **Step 1: Failing tests** (via `main` with fake registry, temp dirs, temp git repos): scenario `bump-adds-postinstall` → exit 0, stdout summary contains `1 new`; with `--fail-on` → exit 1; `--fail-on` + registry down → 3; `approve @kitty-fixture/fluffy` writes pin, rerun → no NEW finding; `revoke` removes; `init` writes pins and prints pending list; `explain` prints scripts, launched files and digests; `--format json` output passes `validateReport`; unknown flag → 2.
- [ ] **Step 2:** FAIL → implement (hand-rolled parser: `--k v`, `--k=v`, boolean flags, positionals) → PASS.
- [ ] **Step 3:** `npm run build && node bin/scriptkitty.js --version` prints `0.1.0`. Commit `feat(cli): check/init/approve/revoke/explain`.

### Task 14: pnpm adapter + approvals

**Files:** Create `src/lockfiles/pnpm.ts`, `src/approvals/pnpm.ts`, `test/fixtures/pnpm/adapter/{pnpm-lock.yaml,pnpm-workspace.yaml,package.json}`; Test `test/unit/lockfile-pnpm.test.ts`

**Interfaces:** implements `LockfileAdapter` (`pm: 'pnpm'`) and `ApprovalReader`.
- Parse `lockfileVersion: '9.0'` (`packages` keys `name@version`, scoped `@s/n@v`; `resolution.integrity` → registry; `resolution.tarball` → tarball; `resolution.type: git`/`commit` → git; `link:`/`file:` in importers → link/file); `requiresBuild: true` → `true`, otherwise `'unknown'` (registry decides). Lockfile `<9` → `LockfileError` ("regenerate with pnpm ≥9").
- Approvals: `pnpm-workspace.yaml` `allowBuilds: { name: true }` (false ignored); legacy `onlyBuiltDependencies: [..]` in workspace yaml and `package.json#pnpm.onlyBuiltDependencies`. **Verify against https://pnpm.io/settings/build first; record `// spec:`.**

- [ ] Steps: fixture with every source kind and peer-suffixed keys (`a@1.0.0(b@2.0.0)`) → failing tests (suffix stripped, deduped) → implement → PASS → commit `feat(pnpm): adapter and allowBuilds reader`.

### Task 15: Yarn classic adapter

**Files:** Create `src/lockfiles/yarn-classic.ts`, `test/fixtures/yarn-classic/adapter/yarn.lock`; Test `test/unit/lockfile-yarn-classic.test.ts`, `test/fuzz/yarn-classic.fuzz.test.ts`

**Interfaces:** `parseYarnV1(text: string): Record<string, Record<string, string | Record<string,string>>>` (hand parser: indentation blocks, comma-separated quoted specifiers, `key value` and `key "value"` lines, nested `dependencies:` blocks); adapter `pm: 'yarn-classic'`, `hasInstallScript: 'unknown'` for registry; `resolved` with `#<sha>` on codeload/git → git; `file:` → file. Approvals: none (reader returns `[]`; engine adds an info line "Yarn 1 runs all install scripts" — add `notes: string[]` to `Report`? **No:** emit it in text renderer when lockfile pm is `yarn-classic`; keeps schema v1 unchanged).

- [ ] Steps: fixture (multi-specifier headers `"a@^1", a@~1.2:`, scoped, git) → failing tests + fuzz (no non-`LockfileError` throws) → implement → PASS → commit `feat(yarn): classic lockfile adapter`.

### Task 16: Yarn Berry adapter + approvals

**Files:** Create `src/lockfiles/yarn-berry.ts`, `src/approvals/yarn.ts`, `test/fixtures/yarn-berry/adapter/{yarn.lock,.yarnrc.yml,package.json}`; Test `test/unit/lockfile-yarn-berry.test.ts`

**Interfaces:** adapter `pm: 'yarn-berry'` parses YAML (`yaml` package); `resolution: "name@npm:1.2.3"` → registry; `@git`/`#commit=` → git; `@file:`/`@portal:`/`@link:` → file/link; `@workspace:` → workspace; `checksum` is NOT SRI (Yarn's own cache checksum) → integrity taken from registry manifest `dist.integrity` in Task 7's fallback. Approvals: `package.json#dependenciesMeta.<name>.built === true` → approval; `.yarnrc.yml enableScripts: false` noted (no approvals implied). **Verify against https://yarnpkg.com/configuration/manifest#dependenciesMeta and /configuration/yarnrc#enableScripts; record `// spec:`.**

- [ ] Steps: fixture → failing tests → implement → PASS → commit `feat(yarn): berry adapter and dependenciesMeta reader`.

### Task 17: Bun adapter + approvals

**Files:** Create `src/util/jsonc.ts`, `src/lockfiles/bun.ts`, `src/approvals/bun.ts`, `test/fixtures/bun/adapter/{bun.lock,package.json}`; Test `test/unit/lockfile-bun.test.ts`, `test/fuzz/jsonc.fuzz.test.ts`

**Interfaces:** `parseJsonc(text: string): unknown` (strips `//` and `/* */` comments outside strings and trailing commas, then `JSON.parse`; throws `LockfileError`). Bun adapter: `packages` entries `[ident, registryOrEmpty, meta, integrity]` → `name@version` from `ident`; `github:`/`git+` idents → git; `file:`/`link:`/`workspace:` → respective. `hasInstallScript: 'unknown'` unless meta exposes a script flag. Approvals: `package.json#trustedDependencies` (array). **Generate a real `bun.lock` locally (`bun install --lockfile-only` in a temp dir against the fake registry, bun 1.4.4 is available) and inspect it; record observed fields in `// spec:`; then hand-trim it into the fixture.** Document in `src/approvals/bun.ts` that Bun has a built-in default trusted list that scriptkitty does not treat as approval.

- [ ] Steps: generate + trim fixture → failing tests (incl. JSONC fuzz) → implement → PASS → commit `feat(bun): bun.lock adapter and trustedDependencies reader`.

### Task 18: Deno adapter + approvals

**Files:** Create `src/lockfiles/deno.ts`, `src/approvals/deno.ts`, `test/fixtures/deno/adapter/{deno.lock,deno.json}`; Test `test/unit/lockfile-deno.test.ts`

**Interfaces:** parse `deno.lock` `version` `"4"`/`"5"`: `npm` map keys `name@version` (strip `_peer` suffixes) with `integrity` → registry; `remote`/`jsr` entries ignored (no npm install scripts). Older versions → `LockfileError`. Approvals: Deno's config key for allowing npm lifecycle scripts in `deno.json` if one exists, else none (reader returns `[]` and docs show `deno install --allow-scripts=npm:<pkg>`). **Install Deno for this task (`curl -fsSL https://deno.land/install.sh | sh` or the GitHub release zip — not the npm `deno` package, which has a postinstall), generate a real lockfile against the fake registry (`NPM_CONFIG_REGISTRY=<fake> deno install`), check https://docs.deno.com for `allowScripts`; record `// spec:`.**

- [ ] Steps: generate + trim fixture → failing tests → implement → PASS → commit `feat(deno): deno.lock adapter`.

### Task 19: Conformance harness (real package managers)

**Files:** Create `test/conformance/run.ts`, `test/conformance/pm-commands.ts`, `test/conformance/golden/<pm>/<scenario>.json`, `.github/workflows/conformance.yml`

**Interfaces:**
- `PM_COMMANDS: Record<string /* e.g. 'npm@12' */, { setup: string[]; lockOnly: (registry: string) => string[][]; lockfile: string }>` — npm `install --package-lock-only --ignore-scripts --registry <r>`; pnpm `install --lockfile-only --ignore-scripts --registry <r>`; yarn@1 `install --ignore-scripts --registry <r>` (temp dir, discarded node_modules); yarn@4 `YARN_NPM_REGISTRY_SERVER=<r> YARN_UNSAFE_HTTP_WHITELIST=127.0.0.1 YARN_ENABLE_SCRIPTS=false yarn install --mode=update-lockfile`; bun `install --lockfile-only` with `NPM_CONFIG_REGISTRY`; deno `install` with `NPM_CONFIG_REGISTRY`. Verify each flag with `<pm> --help` in CI step logs.
- `run.ts <pmKey> [--update]`: for each `SCENARIOS` entry: start fake registry, write base `package.json`, generate lockfile, `git commit`; write head `package.json` (+ pins), generate lockfile; run `main(['check','--base','HEAD','--format','json'])`; compare projection `{kind,name,version}[]` to golden (`--update` rewrites goldens). Scenario `expected` from `test/scenarios.ts` must equal golden for every PM (assert, so goldens can't drift from intent).

- [ ] **Step 1:** Run locally for `npm@10`, `pnpm` (local), `yarn@1`, `bun` → all scenarios match `expected`.
- [ ] **Step 2:** `conformance.yml` matrix: `npm@10, npm@11, npm@12, pnpm@9, pnpm@10, pnpm@11, yarn@1, yarn@4, bun@latest-1.x, deno@2.x`; install PMs via `npm i -g <pm>@<v> --ignore-scripts` / `corepack` / `oven-sh/setup-bun` / `denoland/setup-deno` (SHA-pinned); `permissions: contents: read`; weekly `schedule` too (format drift alarm).
- [ ] **Step 3:** Commit `test: real package-manager conformance matrix`.

### Task 20: SARIF and GitLab Code Quality reporters

**Files:** Create `src/report/sarif.ts`, `src/report/gitlab.ts`; Test `test/unit/report-sarif.test.ts`, `test/unit/report-gitlab.test.ts`

**Interfaces:** `renderSarif(r: Report): string` — SARIF 2.1.0, `tool.driver.name 'scriptkitty'`, one `rule` per `FindingKind` (`id` = kind, `shortDescription`, `helpUri` → README anchor), `level` high→`error`, warn→`warning`, info→`note`; `locations[0].physicalLocation.artifactLocation.uri` = lockfile (posix), `region.startLine` = `line ?? 1`; `partialFingerprints.scriptkitty/v1` = `sha256Hex(kind|name|version)`. `renderGitlab(r: Report): string` — array of `{ description, check_name: kind, fingerprint, severity: high→'critical'|warn→'minor'|info→'info', location: { path, lines: { begin } } }`.

- [ ] Steps: failing tests (validate SARIF against the official 2.1.0 JSON schema vendored at `test/schemas/sarif-2.1.0.json` using a tiny dev-only validator, or `ajv` as **devDependency** only; snapshot GitLab output; attacker-ish name/detail escaped as JSON only) → implement → wire `--format sarif|gitlab` in CLI test → PASS → commit `feat(report): SARIF and GitLab code quality`.

### Task 21: GitHub Action (two-stage, fork-safe)

**Files:** Create `src/integrations/github.ts`, `action/action.yml`, `action/src/main.ts`, `action/dist/index.js` (built), `.github/workflows/examples/scriptkitty-analyze.yml`, `.github/workflows/examples/scriptkitty-comment.yml`, `.github/workflows/action-e2e.yml`, `.github/workflows/dist-check.yml`, `docs/github-action.md`; Test `test/unit/github.test.ts`, `test/unit/action.test.ts`

**Interfaces:**
- `upsertPrComment(o: { api: string; repo: string; pr: number; token: string; body: string; fetch?: typeof fetch }): Promise<'created'|'updated'>` — lists comments (paged `per_page=100`), finds one whose body starts with `<!-- scriptkitty -->`, PATCH or POST.
- `action.yml`: `runs.using: node24`, `main: dist/index.js`; inputs `mode` (`analyze`|`comment`, default `analyze`), `base` (default `${{ github.event.pull_request.base.sha }}`), `fail-on` (default empty = report-only), `registry`, `report-path` (default `scriptkitty-report.json`), `sarif-path` (default `scriptkitty.sarif`), `github-token` (comment mode only), `pr-number` (comment mode). Outputs `findings`, `high`, `exit-code`.
- `action/src/main.ts`: reads `INPUT_*` env, writes `GITHUB_OUTPUT`, appends `renderMarkdown` to `GITHUB_STEP_SUMMARY`. analyze: `runCheck` → write JSON + SARIF + `pr-number.txt`? **No** — PR number comes only from the comment workflow's `github.event.workflow_run.pull_requests[0].number`, never from the artifact. comment: read `report-path`, `validateReport`, `renderMarkdown`, `upsertPrComment`. `pinFileChanged` computed in analyze via `gitReader(base)` vs head content of `scriptkitty.lock.json`, stored in report? **Not in schema v1** — instead analyze writes it into the markdown summary only, and comment mode recomputes nothing; add field `meta?: { pinFileChanged?: boolean }` to `Report` as optional and to the validator/schema in this task (schema remains v1: additive optional).
- Example workflows: analyze (`on: pull_request`, `permissions: contents: read, security-events: write` only for SARIF upload job, checkout `fetch-depth: 0` + `persist-credentials: false`, `uses: ahmadjehad2000/scriptkitty@<sha>`, `actions/upload-artifact` the report, `github/codeql-action/upload-sarif`); comment (`on: workflow_run: workflows: [scriptkitty-analyze], types: [completed]`, `permissions: pull-requests: write, actions: read`, **no checkout**, `actions/download-artifact` with `run-id: ${{ github.event.workflow_run.id }}`, then the action in `mode: comment`).

- [ ] **Step 1: Failing tests:** `upsertPrComment` against a mock fetch: creates when absent, updates when marker present on page 2; action main in analyze mode on npm scenario fixture writes outputs/summary/files; comment mode rejects an invalid artifact (exit 2, no API call); markdown with name containing `@everyone` and backticks is neutralized.
- [ ] **Step 2:** FAIL → implement → PASS; `npm run bundle:action`; commit dist.
- [ ] **Step 3:** `dist-check.yml`: rebuild with pinned Bun version and `git diff --exit-code action/dist`. `action-e2e.yml`: `uses: ./action` on `test/fixtures/npm/bump-adds-postinstall/head` with a `base` built by committing fixtures into a temp git repo inside the job; assert `steps.sk.outputs.high == '1'`; run once with `fail-on: changed,new` and `continue-on-error`, assert outcome `failure`.
- [ ] **Step 4:** `docs/github-action.md`: both recipes, why two stages (fork token read-only; `pull_request_target` pwn-request), required `fetch-depth: 0`.
- [ ] **Step 5:** Commit `feat(action): fork-safe two-stage GitHub Action`.

### Task 22: GitLab integration

**Files:** Create `src/integrations/gitlab.ts`, `ci/gitlab/scriptkitty.gitlab-ci.yml`, `docs/gitlab.md`; Modify `src/cli.ts` (command `gitlab-note --report <file>`); Test `test/unit/gitlab.test.ts`

**Interfaces:** `upsertMrNote(o: { api: string; projectId: string; mrIid: number; token: string; body: string; fetch?: typeof fetch }): Promise<'created'|'updated'>` (`PRIVATE-TOKEN` header; paged notes; marker match). CLI `gitlab-note` reads `CI_API_V4_URL`, `CI_PROJECT_ID`, `CI_MERGE_REQUEST_IID`, `SCRIPTKITTY_GITLAB_TOKEN`; missing token → prints "skipping MR note" and exits 0.
- Template job `scriptkitty`: `rules: - if: $CI_PIPELINE_SOURCE == "merge_request_event"`, `variables: GIT_DEPTH: 0, SCRIPTKITTY_VERSION: "0.1.0"`; script downloads `scriptkitty-linux-x64` + `SHA256SUMS` from the GitHub release for `SCRIPTKITTY_VERSION`, `sha256sum -c --ignore-missing`, runs `check --base $CI_MERGE_REQUEST_DIFF_BASE_SHA --format gitlab --output gl-code-quality-report.json`, then `check ... --format json --output scriptkitty-report.json`, then `gitlab-note --report scriptkitty-report.json`; `artifacts: reports: codequality: gl-code-quality-report.json`; `allow_failure` unless `SCRIPTKITTY_FAIL_ON` set (passed through to `--fail-on`).

- [ ] Steps: failing tests for `upsertMrNote` (mock) and CLI skip path → implement → PASS → lint template with `npx gitlab-ci-local --preview` if installable without scripts, else a YAML-parse + key-shape unit test (`test/unit/gitlab-template.test.ts`) → docs (incl. "no live GitLab run in our CI") → commit `feat(gitlab): MR note, code quality, CI template`.

### Task 23: Pre-commit hook

**Files:** Create `.pre-commit-hooks.yaml`, `docs/pre-commit.md`; Test `test/unit/precommit.test.ts`

- [ ] `.pre-commit-hooks.yaml`: `id: scriptkitty`, `name: scriptkitty`, `entry: scriptkitty check --base HEAD --offline --fail-on`, `language: node`, `files: (^|/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|deno\.lock|scriptkitty\.lock\.json)$`, `pass_filenames: false`. Test parses it with `yaml` and asserts the regex matches each lockfile name and not `package.json`. Docs: pre-commit, husky (`.husky/pre-commit`), lefthook (`lefthook.yml`) snippets; note `--offline` uses cache only, so `INCOMPLETE` → exit 3 when cache is cold; recommend `scriptkitty check` once online to warm it. Commit `feat: pre-commit hook`.

### Task 24: Runtimes, binaries, release, dogfood, hygiene workflows

**Files:** Create `.github/workflows/{runtimes,dogfood,codeql,release}.yml`, `scriptkitty.lock.json`, `test/unit/no-secrets.test.ts`, `docs/runtimes.md`

- [ ] **Step 1:** `runtimes.yml`: Bun job (`bun install --ignore-scripts`, `bun x vitest run` — if vitest-under-bun is flaky, run `bun bin/scriptkitty.js check` on the npm scenarios instead and assert outputs); Deno job: `deno run --allow-read --allow-env --allow-run=git --allow-net=127.0.0.1 dist/cli-entry.js check ...` against fake registry started by a Node step; must not use `-A`. Add `src/cli-entry.ts` if needed (calls `main(process.argv.slice(2))` and `process.exit`).
- [ ] **Step 2:** Binary build: `bun build --compile src/cli-entry.ts --target=bun-<t> --outfile scriptkitty-<t>` for `linux-x64, linux-arm64, darwin-x64, darwin-arm64, windows-x64`; smoke `./scriptkitty-linux-x64 --version` locally now.
- [ ] **Step 3:** `release.yml` (on tag `v*`; jobs: build binaries, `SHA256SUMS`, `actions/attest-build-provenance`, GitHub release upload; `npm publish --provenance --access public` via trusted publishing `id-token: write`). Gate the publish job behind `environment: release` (manual approval). Do not tag or publish in this plan.
- [ ] **Step 4:** Dogfood: `npm ci --ignore-scripts && npm run build && node bin/scriptkitty.js init`, review pending (expect esbuild via vitest), `approve` each with a note, commit `scriptkitty.lock.json`; `dogfood.yml` runs `check --fail-on any`; also asserts `npm ls --omit=dev --all --json` has no package with `hasInstallScript` (runtime deps script-free).
- [ ] **Step 5:** `no-secrets.test.ts`: walk `test/`, `src/`, `docs/` and fail on patterns `npm_[A-Za-z0-9]{36}`, `ghp_[A-Za-z0-9]{36}`, `glpat-[A-Za-z0-9_-]{20}`, `-----BEGIN .*PRIVATE KEY-----`; also fail on any `"name"` in fixtures not starting with `@kitty-fixture/` (allowlist: fixture root package names `kitty-fixture-*`).
- [ ] **Step 6:** `codeql.yml` (javascript-typescript, SHA-pinned). Commit `ci: runtimes, binaries, release, dogfood`.

### Task 25: README, threat model, docs, demo

**Files:** Create `README.md`, `demo/demo.tape`, `demo/fixture/**`, `demo/scriptkitty.gif`

- [ ] **Step 1:** README sections: mascot + one-liner ("who in your node_modules wants to run code at install time?"); why (npm 12 / pnpm 11 name-based approvals; Shai-Hulud; sources linked: GitHub changelog 2026-06-09, npm approve-scripts docs, pnpm build settings, CISA 2025-09-23 alert, Datadog Security Labs, Wiz); quickstart per PM; CI (GitHub/GitLab/pre-commit links); finding kinds table; exit codes; `## THREAT_MODEL` copied from the spec (catches / does not catch / network use); runtimes; comparison (npm approve-scripts, pnpm approve-builds, LavaMoat allow-scripts, Socket) stated factually.
- [ ] **Step 2:** `demo/demo.tape` (vhs): in `demo/fixture`, start fake registry (`node demo/serve.mjs &`), show `scriptkitty check` clean, `git checkout bump` where `@kitty-fixture/fluffy` 1.0.0→1.0.1 gains `postinstall: node setup.js`, run `scriptkitty check --base main` → `NEW_SCRIPTED`/`CHANGED_APPROVED` line; ≤ 20 s. Render with `vhs` if installable; otherwise commit the tape and record GIF rendering as a TODO in the final report (not silently skipped).
- [ ] **Step 3:** Commit `docs: README, threat model, demo`.

### Task 26: Final verification and push

- [ ] `npm run typecheck && npm test` → all green (paste counts in the report).
- [ ] `node test/conformance/run.ts` for every PM available locally → matches goldens.
- [ ] `node bin/scriptkitty.js check --fail-on any` in repo root → exit 0.
- [ ] `npm run bundle:action && git diff --exit-code action/dist`.
- [ ] Request whole-branch review (superpowers:requesting-code-review), fix, then `git push -u origin claude/epic-cerf-nq9sr9`. No PR unless asked.
