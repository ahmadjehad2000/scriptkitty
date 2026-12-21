/**
 * Command-line shell over the engine: argument parsing, readers, registry client, rendering, pin
 * file writes and exit codes. No framework: flags are `--k v`, `--k=v`, boolean `--k`, and
 * `--fail-on[=list]` (optional value); everything else is a positional.
 *
 * Output (R29): every attacker-controlled string (package names, versions, scripts, paths, error
 * messages from lower layers) goes through sanitizeText, and no emitted line may start with `::`.
 * Exit codes: 0 ok · 1 policy failure · 2 usage/config/lockfile/pin-file error (and internal
 * errors) · 3 incomplete analysis under `--fail-on`.
 */
import { randomBytes } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { analyzeNames, runCheck, runInit, type Exists } from './core/engine.js';
import { UsageError, type Analyzed } from './core/model.js';
import {
  addPin,
  emptyPins,
  hasPin,
  isDigestPinned,
  isSourcePinned,
  parsePins,
  PIN_FILENAME,
  PinFileError,
  revokePins,
  serializePins,
  type PinFile,
} from './core/pins.js';
import { exitCode, parseFailOn } from './core/policy.js';
import { detectLockfiles } from './lockfiles/detect.js';
import { LockfileError } from './lockfiles/types.js';
import { defaultCacheDir, createFsCache } from './registry/cache.js';
import { createRegistryClient, type RegistryClient } from './registry/client.js';
import { loadRegistryConfigFromDisk } from './registry/config.js';
import { renderJson } from './report/json.js';
import { sanitizeText } from './report/sanitize.js';
import { guardLine, renderText } from './report/text.js';
import { fsExists, fsReader, MAX_FILE_BYTES, type ReadFile } from './util/fsread.js';
import { gitReader } from './util/git.js';
import { quoteClip } from './util/lines.js';
import { VERSION } from './version.js';

export interface Io {
  stdout(s: string): void;
  stderr(s: string): void;
  cwd: string;
  env: Record<string, string | undefined>;
  /** Whether stdout is a terminal (colour only then, and only without NO_COLOR). */
  isTTY?: boolean;
}

export function defaultIo(): Io {
  return {
    stdout: (s) => {
      process.stdout.write(s);
    },
    stderr: (s) => {
      process.stderr.write(s);
    },
    cwd: process.cwd(),
    env: process.env,
    isTTY: process.stdout.isTTY === true,
  };
}

const HELP = `scriptkitty ${VERSION}

Usage: scriptkitty <command> [options]

Commands:
  check                 report new or changed install-time code in the lockfile
  init                  pin the package manager's current approvals, list the rest as pending
  approve <pkg...>      pin the current install-time code of these packages
  revoke <pkg...>       remove the pins of these packages
  explain <pkg>         show scripts, launched files, digests and pin status

check options:
  --base <ref>              compare against a git ref (its .npmrc/.yarnrc.yml configure the registry)
  --base-lockfile <path>    compare against a lockfile on disk
  --format text|json        output format (default text)
  --fail-on[=list]          exit 1 on these findings: changed,new,unverifiable,pending,incomplete,
                            any, none (bare: changed,new,unverifiable); incomplete analysis exits 3
  --lockfile <path>         analyse only this detected lockfile
  --output <file>           write the report to a file instead of stdout
  --deep                    download every registry tarball, ignoring script hints

init options:
  --deep                    download every registry tarball, ignoring script hints

approve options:
  --note <text>             record a note with the pin

Common options:
  --registry <url>          default registry (check, init, approve, explain)
  --offline                 use only the local cache (check, init, approve, explain)
  --version                 print the version
  --help                    print this help

Exit codes: 0 ok, 1 policy failure, 2 usage or configuration error, 3 incomplete under --fail-on.
`;

type Kind = 'value' | 'bool' | 'optional';
type Command = 'check' | 'init' | 'approve' | 'revoke' | 'explain';

const NET: Record<string, Kind> = { registry: 'value', offline: 'bool' };
const COMMANDS: Record<Command, { flags: Record<string, Kind>; min: number; max: number }> = {
  check: {
    flags: {
      ...NET,
      base: 'value',
      'base-lockfile': 'value',
      format: 'value',
      'fail-on': 'optional',
      lockfile: 'value',
      output: 'value',
      deep: 'bool',
    },
    min: 0,
    max: 0,
  },
  init: { flags: { ...NET, deep: 'bool' }, min: 0, max: 0 },
  approve: { flags: { ...NET, note: 'value' }, min: 1, max: Infinity },
  revoke: { flags: {}, min: 1, max: Infinity },
  explain: { flags: { ...NET }, min: 1, max: 1 },
};

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** Quoted, clipped and sanitized: for attacker- or user-controlled strings inside messages. */
const q = (s: string): string => sanitizeText(quoteClip(s));
const t = (s: string): string => sanitizeText(s);

interface Args {
  flags: Map<string, string | true>;
  positionals: string[];
}

function parseArgs(cmd: Command, argv: string[]): Args {
  const spec = COMMANDS[cmd];
  const flags = new Map<string, string | true>();
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('-') || a === '-') {
      positionals.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = a.startsWith('--') ? a.slice(2, eq < 0 ? undefined : eq) : '';
    const kind = name !== '' && has(spec.flags, name) ? spec.flags[name] : undefined;
    if (kind === undefined) throw new UsageError(`unknown option ${q(eq < 0 ? a : a.slice(0, eq))} for ${cmd}`);
    if (flags.has(name)) throw new UsageError(`--${name} given more than once`);
    let value: string | true;
    if (eq >= 0) {
      if (kind === 'bool') throw new UsageError(`--${name} takes no value`);
      value = a.slice(eq + 1);
    } else if (kind === 'bool') {
      value = true;
    } else if (kind === 'optional') {
      const next = argv[i + 1];
      value = next !== undefined && !next.startsWith('-') ? (i++, next) : true;
    } else {
      const next = argv[++i];
      if (next === undefined) throw new UsageError(`--${name} needs a value`);
      value = next;
    }
    flags.set(name, value);
  }
  if (positionals.length < spec.min) throw new UsageError(`${cmd} needs at least ${spec.min} package name`);
  if (positionals.length > spec.max) throw new UsageError(`unexpected argument ${q(positionals[spec.max]!)} for ${cmd}`);
  return { flags, positionals };
}

const str = (a: Args, k: string): string | undefined => {
  const v = a.flags.get(k);
  return typeof v === 'string' ? v : undefined;
};
const bool = (a: Args, k: string): boolean => a.flags.get(k) === true;

/** Write lines to a stream, each guarded against workflow-command injection. */
function emit(write: (s: string) => void, lines: string[]): void {
  if (lines.length > 0) write(lines.map(guardLine).join('\n') + '\n');
}

async function makeClient(io: Io, a: Args, projectRead: ReadFile): Promise<RegistryClient> {
  const override = str(a, 'registry');
  const cfg = await loadRegistryConfigFromDisk({ cwd: io.cwd, env: io.env, projectRead, ...(override !== undefined ? { override } : {}) });
  const warn: string[] = [];
  if (cfg.missingEnv.length > 0) {
    warn.push(`warning: auth env vars not set (their registry credentials are not sent): ${t(cfg.missingEnv.join(', '))}`);
  }
  if (cfg.ignoredEnv.length > 0) {
    warn.push(`warning: auth env var references ignored: ${t(cfg.ignoredEnv.join(', '))} (not allowlisted; list them in SCRIPTKITTY_AUTH_ENV)`);
  }
  emit(io.stderr, warn);
  return createRegistryClient(cfg, { cache: createFsCache(defaultCacheDir(io.env)), offline: bool(a, 'offline') });
}

const errCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? 'error';

/**
 * `--base-lockfile`: the file's content for every lockfile name detected on head (and only those
 * exist), so the base is parsed by the same adapter as the head lockfile it replaces.
 */
async function baseLockfileReader(
  io: Io,
  file: string,
  head: ReadFile,
  headExists: Exists,
  lockfile: string | undefined,
): Promise<{ read: ReadFile; exists: Exists }> {
  const abs = path.resolve(io.cwd, file);
  let content: string;
  try {
    if ((await stat(abs)).size > MAX_FILE_BYTES) throw new UsageError(`--base-lockfile ${q(file)} is too large`);
    content = await readFile(abs, 'utf8');
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError(`cannot read --base-lockfile ${q(file)}: ${errCode(e)}`);
  }
  let names = (await detectLockfiles(head, headExists)).map((l) => l.path);
  if (lockfile !== undefined) names = names.filter((n) => n === lockfile);
  if (names.length > 1) {
    throw new UsageError(`--base-lockfile is ambiguous with several lockfiles (${names.map(q).join(', ')}); pass --lockfile`);
  }
  const detected = new Set(names);
  return {
    read: async (rel) => (detected.has(rel) ? content : undefined),
    exists: async (rel) => detected.has(rel),
  };
}

async function check(io: Io, a: Args): Promise<number> {
  const format = str(a, 'format') ?? 'text';
  if (format === 'sarif' || format === 'gitlab') throw new UsageError(`format not yet supported: ${format}`);
  if (format !== 'text' && format !== 'json') throw new UsageError(`unknown format ${q(format)}; expected text or json`);
  const failOn = parseFailOn(a.flags.get('fail-on'));
  const baseRef = str(a, 'base');
  const baseFile = str(a, 'base-lockfile');
  if (baseRef !== undefined && baseFile !== undefined) throw new UsageError('--base and --base-lockfile cannot be used together');
  const lockfile = str(a, 'lockfile');
  const output = str(a, 'output');

  const head = fsReader(io.cwd);
  const headExists = fsExists(io.cwd);
  let base: { read: ReadFile; exists: Exists } | undefined;
  // R21(b): under --base the registry config is the base's (trusted), never the pull request's.
  let projectRead = head;
  if (baseRef !== undefined) {
    base = gitReader(io.cwd, baseRef);
    projectRead = base.read;
  } else if (baseFile !== undefined) {
    base = await baseLockfileReader(io, baseFile, head, headExists, lockfile);
  }
  const client = await makeClient(io, a, projectRead);
  const report = await runCheck({
    head,
    headExists,
    client,
    ...(base !== undefined ? { base: base.read, baseExists: base.exists } : {}),
    ...(lockfile !== undefined ? { lockfile } : {}),
    deep: bool(a, 'deep'),
  });
  const color = output === undefined && io.isTTY === true && !io.env['NO_COLOR'];
  const text = format === 'json' ? renderJson(report) : renderText(report, { color });
  if (output === undefined) io.stdout(text);
  else {
    try {
      await writeFile(path.resolve(io.cwd, output), text, { mode: 0o644 });
    } catch (e) {
      throw new UsageError(`cannot write --output ${q(output)}: ${errCode(e)}`);
    }
  }
  return exitCode(report.findings, failOn);
}

/** Atomic: temp file in the same directory, then rename over the pin file. */
async function writePins(io: Io, pins: PinFile): Promise<void> {
  const target = path.join(io.cwd, PIN_FILENAME);
  const tmp = path.join(io.cwd, `.${PIN_FILENAME}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, serializePins(pins), { mode: 0o644, flag: 'wx' });
    await rename(tmp, target);
  } catch (e) {
    await rm(tmp, { force: true });
    throw new UsageError(`cannot write ${PIN_FILENAME}: ${errCode(e)}`);
  }
}

const id = (a: Analyzed): string => `${t(a.pkg.name)}@${t(a.pkg.version)}`;
const where = (a: Analyzed): string => `${t(a.pkg.lockfile)}${a.pkg.line !== undefined ? `:${a.pkg.line}` : ''}`;

async function init(io: Io, a: Args): Promise<number> {
  const head = fsReader(io.cwd);
  const client = await makeClient(io, a, head);
  const { pins, pending } = await runInit({ head, headExists: fsExists(io.cwd), client, now: new Date(), deep: bool(a, 'deep') });
  await writePins(io, pins);
  const nReg = Object.values(pins.registry).reduce((n, l) => n + l.length, 0);
  const nSrc = Object.keys(pins.sources).length;
  const reason = (p: Analyzed): string =>
    p.incomplete !== undefined
      ? `incomplete: ${t(p.incomplete)}`
      : p.pkg.source !== 'registry'
        ? `${p.pkg.source} source`
        : 'install scripts, not approved';
  emit(io.stdout, [
    `wrote ${PIN_FILENAME}: ${nReg} registry digest(s), ${nSrc} source pin(s)`,
    pending.length === 0 ? '0 pending' : `${pending.length} pending:`,
    ...pending.map((p) => `  ${id(p)} (${where(p)}) — ${reason(p)}`),
  ]);
  return 0;
}

async function approve(io: Io, a: Args): Promise<number> {
  const names = [...new Set(a.positionals)];
  const note = str(a, 'note');
  const head = fsReader(io.cwd);
  const client = await makeClient(io, a, head);
  const { analyzed, pins } = await analyzeNames({ head, headExists: fsExists(io.cwd), client, names });
  const now = new Date();
  let next = pins;
  const done: Analyzed[] = [];
  // All or nothing: any problem aborts before the pin file is written.
  for (const name of names) {
    const entries = analyzed.filter((x) => x.pkg.name === name);
    const broken = entries.find((x) => x.pkg.source === 'registry' && x.incomplete !== undefined);
    if (broken !== undefined) throw new UsageError(`cannot analyse ${q(`${name}@${broken.pkg.version}`)}: ${broken.incomplete}`);
    // Registry entries need a fingerprint; git/tarball/file entries are pinned by commit or integrity.
    const scripted = entries.filter((x) => x.pkg.source !== 'registry' || x.fp !== undefined);
    if (scripted.length === 0) throw new UsageError(`not an install-script package: ${q(name)}`);
    for (const x of scripted) {
      next = addPin(next, x, now, note);
      done.push(x);
    }
  }
  await writePins(io, next);
  const warn: string[] = [];
  const lines = new Set<string>();
  for (const x of done) {
    if (x.fp?.opaque === true) warn.push(`warning: ${id(x)}: launched files unknown; approving pins the whole tarball`);
    lines.add(`approved ${id(x)} ${x.fp !== undefined ? `digest ${x.fp.digest.slice(0, 12)}` : `${x.pkg.source} source`}`);
  }
  emit(io.stderr, [...new Set(warn)]);
  emit(io.stdout, [...lines]);
  return 0;
}

async function readPins(io: Io): Promise<PinFile> {
  const text = await fsReader(io.cwd)(PIN_FILENAME);
  return text === undefined ? emptyPins() : parsePins(text);
}

async function revoke(io: Io, a: Args): Promise<number> {
  const names = [...new Set(a.positionals)];
  let pins = await readPins(io);
  for (const name of names) {
    if (!hasPin(pins, name)) throw new UsageError(`no pin for ${q(name)}`);
    pins = revokePins(pins, name);
  }
  await writePins(io, pins);
  emit(io.stdout, names.map((n) => `revoked ${t(n)}`));
  return 0;
}

function explainEntry(x: Analyzed, pins: PinFile): string[] {
  const { pkg } = x;
  const out = [`${id(x)} (${where(x)})`, `  source: ${pkg.source}`];
  out.push(`  scripted: ${x.scripted === true ? 'yes' : x.scripted === false ? 'no' : 'unknown'}`);
  if (x.incomplete !== undefined) out.push(`  incomplete: ${t(x.incomplete)}`);
  if (x.fp !== undefined) {
    const scripts = Object.entries(x.fp.scripts);
    out.push(scripts.length === 0 ? '  scripts: none' : '  scripts:');
    for (const [k, v] of scripts) out.push(`    ${t(k)}: ${t(v ?? '')}`);
    const launched = Object.entries(x.fp.launched);
    out.push(launched.length === 0 ? '  launched: none' : '  launched:');
    for (const [p, h] of launched) out.push(`    ${t(p)} ${h === 'missing' ? 'missing' : `sha256 ${t(h)}`}`);
    out.push(`  digest: ${x.fp.digest}`, `  opaque: ${x.fp.opaque ? 'yes' : 'no'}`);
  }
  if (x.fallback !== undefined) out.push(`  fallback: whole ${x.fallback} (${t(x.fallbackReason ?? '')})`);
  if (x.manifestMismatch === true) out.push("  manifest mismatch: the registry manifest's install scripts differ from the tarball's");
  const reg = has(pins.registry, pkg.name) ? pins.registry[pkg.name]! : undefined;
  const src = has(pins.sources, pkg.name) ? pins.sources[pkg.name]! : undefined;
  if (reg !== undefined) {
    const status = x.fp === undefined ? 'no digest to compare' : isDigestPinned(pins, pkg.name, x.fp.digest) ? 'digest approved' : 'digest not approved';
    out.push(`  pin: ${status}; approved digests:`);
    for (const e of reg) {
      let line = `    ${e.digest} firstVersion ${t(e.firstVersion)} approvedAt ${t(e.approvedAt)}`;
      if (e.opaque === true) line += ' opaque';
      if (e.note !== undefined) line += ` note ${q(e.note)}`;
      out.push(line);
    }
  }
  if (src !== undefined) {
    out.push(`  pin: ${src.source} ${t(src.ref)} (${isSourcePinned(pins, pkg) ? 'matches' : 'does not match'})`);
  }
  if (reg === undefined && src === undefined) out.push('  pin: none');
  return out;
}

async function explain(io: Io, a: Args): Promise<number> {
  const name = a.positionals[0]!;
  const head = fsReader(io.cwd);
  const client = await makeClient(io, a, head);
  const { analyzed, pins } = await analyzeNames({ head, headExists: fsExists(io.cwd), client, names: [name] });
  if (analyzed.length === 0) throw new UsageError(`not in the lockfile: ${q(name)}`);
  emit(io.stdout, analyzed.flatMap((x) => explainEntry(x, pins)));
  return 0;
}

const RUN: Record<Command, (io: Io, a: Args) => Promise<number>> = { check, init, approve, revoke, explain };

async function dispatch(argv: string[], io: Io): Promise<number> {
  const first = argv[0];
  if (first === '--version') {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (first === undefined || argv.includes('--help') || argv.includes('-h')) {
    io.stdout(HELP);
    return 0;
  }
  if (!has(COMMANDS, first)) throw new UsageError(`unknown command ${q(first)}; see --help`);
  const cmd = first as Command;
  return RUN[cmd](io, parseArgs(cmd, argv.slice(1)));
}

export async function main(argv: string[], io: Io = defaultIo()): Promise<number> {
  try {
    return await dispatch(argv, io);
  } catch (e) {
    if (e instanceof UsageError || e instanceof LockfileError || e instanceof PinFileError) {
      emit(io.stderr, [`error: ${sanitizeText(e.message, 1000)}`]);
    } else {
      io.stderr('internal error\n');
      if (io.env['SCRIPTKITTY_DEBUG'] === '1') {
        const stack = e instanceof Error ? (e.stack ?? e.message) : String(e);
        emit(io.stderr, stack.split('\n').map((l) => sanitizeText(l, 1000)));
      }
    }
    return 2;
  }
}
