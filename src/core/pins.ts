import { UsageError } from './model.js';
import type { Analyzed, ResolvedPackage, Source } from './model.js';
import { LockfileError } from '../lockfiles/types.js';
import { parseJsonc } from '../util/jsonc.js';

export const PIN_FILENAME = 'scriptkitty.lock.json';

export interface PinEntry {
  digest: string;
  firstVersion: string;
  approvedAt: string;
  note?: string;
  opaque?: boolean;
}

export interface SourcePin {
  source: Source;
  /** Commit SHA, integrity, or resolved URL. */
  ref: string;
  /** R58: the package manager's own content id (Yarn Berry `<cacheKey>/<checksum>`), when the entry has one. */
  contentId?: string;
}

export interface PinFile {
  version: 1;
  registry: Record<string, PinEntry[]>;
  sources: Record<string, SourcePin>;
}

/** The pin file is malformed. The message names the JSON path, never echoing more than 80 chars of user content. */
export class PinFileError extends Error {
  override name = 'PinFileError';
}

const MAX_NOTE = 500;
const MAX_ECHO = 80;
const DIGEST_RE = /^[0-9a-f]{64}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const SOURCE_KINDS: ReadonlySet<string> = new Set(['git', 'tarball', 'file', 'link', 'workspace']);

const nullMap = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const clip = (s: string): string => (s.length > MAX_ECHO ? `${s.slice(0, MAX_ECHO)}...` : s);
const key = (s: string): string => JSON.stringify(clip(s));

export function emptyPins(): PinFile {
  return { version: 1, registry: nullMap(), sources: nullMap() };
}

function clonePins(p: PinFile): PinFile {
  const out = emptyPins();
  for (const k of Object.keys(p.registry)) out.registry[k] = p.registry[k]!.map((e) => ({ ...e }));
  for (const k of Object.keys(p.sources)) out.sources[k] = { ...p.sources[k]! };
  return out;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * R105/N2: text the strict reader refuses (util/jsonc: U+FFFD anywhere, a lone surrogate, which JSON.stringify writes
 * as an escape). Refused when pinning as when parsing, so a written pin file always reads back.
 */
const ILL_FORMED_RE = /\uFFFD|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Why `note` cannot go into the pin file, or undefined (the parser and `approve --note` share it). */
export function checkNote(note: string): string | undefined {
  if (note.length > MAX_NOTE) return `longer than ${MAX_NOTE} characters`;
  if (CONTROL_RE.test(note)) return 'contains control characters';
  if (ILL_FORMED_RE.test(note)) return 'contains U+FFFD or a lone surrogate';
  return undefined;
}

/** Reason a string is unfit for the pin file, or undefined when it is fine. */
function checkText(s: string, max: number, allowEmpty = false): string | undefined {
  if (s === '' && !allowEmpty) return 'must not be empty';
  if (s.length > max) return `longer than ${max} characters`;
  if (CONTROL_RE.test(s)) return 'contains control characters';
  if (ILL_FORMED_RE.test(s)) return 'contains U+FFFD or a lone surrogate';
  return undefined;
}

const MAX_NAME = 214;
const MAX_VERSION = 200;
const MAX_REF = 2000;

function checkKeys(o: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) throw new PinFileError(`${path}[${key(k)}]: unknown key`);
  }
}

function checkDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)) return false;
  const t = new Date(s);
  return !Number.isNaN(t.getTime()) && t.toISOString() === s;
}

function parseEntry(v: unknown, path: string): PinEntry {
  if (!isPlainObject(v)) throw new PinFileError(`${path}: expected an object`);
  checkKeys(v, ['digest', 'firstVersion', 'approvedAt', 'note', 'opaque'], path);
  const { digest, firstVersion, approvedAt, note, opaque } = v;
  if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) {
    throw new PinFileError(`${path}.digest: expected 64 lowercase hex characters`);
  }
  if (typeof firstVersion !== 'string') throw new PinFileError(`${path}.firstVersion: expected a string`);
  const vWhy = checkText(firstVersion, MAX_VERSION);
  if (vWhy) throw new PinFileError(`${path}.firstVersion: ${vWhy}`);
  if (typeof approvedAt !== 'string' || !checkDate(approvedAt)) {
    throw new PinFileError(`${path}.approvedAt: expected an ISO-8601 UTC timestamp`);
  }
  const entry: PinEntry = { digest, firstVersion, approvedAt };
  if (note !== undefined) {
    if (typeof note !== 'string') throw new PinFileError(`${path}.note: expected a string`);
    const why = checkNote(note);
    if (why) throw new PinFileError(`${path}.note: ${why}`);
    entry.note = note;
  }
  if (opaque !== undefined) {
    if (typeof opaque !== 'boolean') throw new PinFileError(`${path}.opaque: expected a boolean`);
    entry.opaque = opaque;
  }
  return entry;
}

/**
 * Strictly validate and parse a pin file. M6: a duplicate key at any depth is refused (JSON.parse would keep the
 * last occurrence, so a reviewer could approve one value and the tool read another); this file is the trust anchor
 * CODEOWNERS reviews.
 */
export function parsePins(text: string): PinFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new PinFileError(`${PIN_FILENAME}: not valid JSON`);
  }
  try {
    parseJsonc(text, { json: true });
  } catch (e) {
    if (e instanceof LockfileError) throw new PinFileError(`${PIN_FILENAME}: ${e.message}`);
    throw e;
  }
  if (!isPlainObject(raw)) throw new PinFileError('$: expected an object');
  checkKeys(raw, ['version', 'registry', 'sources'], '$');
  if (raw['version'] !== 1) throw new PinFileError('$.version: unsupported version, expected 1');
  const reg = raw['registry'];
  const src = raw['sources'];
  if (!isPlainObject(reg)) throw new PinFileError('$.registry: expected an object');
  if (!isPlainObject(src)) throw new PinFileError('$.sources: expected an object');

  const out = emptyPins();
  for (const name of Object.keys(reg)) {
    const path = `registry[${key(name)}]`;
    const nWhy = checkText(name, MAX_NAME);
    if (nWhy) throw new PinFileError(`${path}: package name ${nWhy}`);
    const list = reg[name];
    if (!Array.isArray(list) || list.length === 0) throw new PinFileError(`${path}: expected a non-empty array`);
    const seen = new Set<string>();
    out.registry[name] = list.map((item, i) => {
      const e = parseEntry(item, `${path}[${i}]`);
      if (seen.has(e.digest)) throw new PinFileError(`${path}[${i}].digest: duplicate digest`);
      seen.add(e.digest);
      return e;
    });
  }
  for (const name of Object.keys(src)) {
    const path = `sources[${key(name)}]`;
    const nWhy = checkText(name, MAX_NAME);
    if (nWhy) throw new PinFileError(`${path}: package name ${nWhy}`);
    const s = src[name];
    if (!isPlainObject(s)) throw new PinFileError(`${path}: expected an object`);
    checkKeys(s, ['source', 'ref', 'contentId'], path);
    if (typeof s['source'] !== 'string' || !SOURCE_KINDS.has(s['source'])) {
      throw new PinFileError(`${path}.source: expected one of ${[...SOURCE_KINDS].join(', ')}`);
    }
    if (typeof s['ref'] !== 'string') throw new PinFileError(`${path}.ref: expected a string`);
    const rWhy = checkText(s['ref'], MAX_REF);
    if (rWhy) throw new PinFileError(`${path}.ref: ${rWhy}`);
    const pin: SourcePin = { source: s['source'] as Source, ref: s['ref'] };
    const cid = s['contentId'];
    if (cid !== undefined) {
      if (typeof cid !== 'string') throw new PinFileError(`${path}.contentId: expected a string`);
      const cWhy = checkText(cid, MAX_REF);
      if (cWhy) throw new PinFileError(`${path}.contentId: ${cWhy}`);
      pin.contentId = cid;
    }
    out.sources[name] = pin;
  }
  return out;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sortedKeys = (o: object): string[] => Object.keys(o).sort(cmp);
const q = JSON.stringify;

/** Deterministic output: sorted keys (by code unit), 2-space indent, trailing newline. */
export function serializePins(p: PinFile): string {
  // Written by hand: a plain JS object would reorder integer-like package names.
  const registry = sortedKeys(p.registry).map((name) => {
    const entries = [...p.registry[name]!].sort(
      (a, b) => cmp(a.approvedAt, b.approvedAt) || cmp(a.digest, b.digest),
    );
    const items = entries.map((e) => {
      const f = [`"approvedAt": ${q(e.approvedAt)}`, `"digest": ${q(e.digest)}`, `"firstVersion": ${q(e.firstVersion)}`];
      if (e.note !== undefined) f.push(`"note": ${q(e.note)}`);
      if (e.opaque !== undefined) f.push(`"opaque": ${q(e.opaque)}`);
      return `      {\n${f.map((l) => `        ${l}`).join(',\n')}\n      }`;
    });
    return `    ${q(name)}: [\n${items.join(',\n')}\n    ]`;
  });
  const sources = sortedKeys(p.sources).map((name) => {
    const s = p.sources[name]!;
    const cid = s.contentId === undefined ? '' : `      "contentId": ${q(s.contentId)},\n`;
    return `    ${q(name)}: {\n${cid}      "ref": ${q(s.ref)},\n      "source": ${q(s.source)}\n    }`;
  });
  const block = (items: string[]): string => (items.length ? `{\n${items.join(',\n')}\n  }` : '{}');
  return `{\n  "registry": ${block(registry)},\n  "sources": ${block(sources)},\n  "version": 1\n}\n`;
}

export function isDigestPinned(p: PinFile, name: string, digest: string): boolean {
  return has(p.registry, name) && p.registry[name]!.some((e) => e.digest === digest);
}

const COMMIT_RE = /^[0-9a-f]{40}$/;

/** Git deps are pinned by full commit only: a branch/tag ref is mutable and never pinnable. */
const sourceRef = (pkg: ResolvedPackage): string | undefined =>
  pkg.source === 'git'
    ? pkg.commit !== undefined && COMMIT_RE.test(pkg.commit)
      ? pkg.commit
      : undefined
    : (pkg.integrity ?? pkg.resolved);

/** R58: a source pin covers an entry only for the same ref and the same content id (both absent, or equal). */
export function isSourcePinned(p: PinFile, pkg: ResolvedPackage): boolean {
  if (pkg.unpinnable !== undefined || !has(p.sources, pkg.name)) return false;
  const s = p.sources[pkg.name]!;
  const ref = sourceRef(pkg);
  return ref !== undefined && s.source === pkg.source && s.ref === ref && s.contentId === pkg.contentId;
}

export function hasPin(p: PinFile, name: string): boolean {
  return has(p.registry, name) || has(p.sources, name);
}

export function addPin(p: PinFile, a: Analyzed, now: Date, note?: string): PinFile {
  if (note !== undefined) {
    const why = checkNote(note);
    if (why) throw new UsageError(`invalid note: ${why}`);
  }
  const { pkg } = a;
  const nWhy = checkText(pkg.name, MAX_NAME);
  if (nWhy) throw new UsageError(`cannot pin ${clip(pkg.name)}: package name ${nWhy}`);
  const out = clonePins(p);
  if (pkg.source === 'registry') {
    if (!a.fp) throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: no fingerprint`);
    const vWhy = checkText(pkg.version, MAX_VERSION);
    if (vWhy) throw new UsageError(`cannot pin ${pkg.name}: version ${vWhy}`);
    if (isDigestPinned(out, pkg.name, a.fp.digest)) return out;
    const entry: PinEntry = {
      digest: a.fp.digest,
      firstVersion: pkg.version,
      approvedAt: now.toISOString(),
    };
    if (note !== undefined) entry.note = note;
    if (a.fp.opaque) entry.opaque = true;
    (out.registry[pkg.name] ??= []).push(entry);
    return out;
  }
  if (pkg.unpinnable !== undefined) throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: ${pkg.unpinnable}`);
  const ref = sourceRef(pkg);
  if (ref === undefined && pkg.source === 'git') {
    throw new UsageError(`mutable git ref cannot be pinned: ${key(`${pkg.name}@${pkg.version}`)}`);
  }
  if (ref === undefined) {
    throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: no commit, integrity or resolved URL`);
  }
  const rWhy = checkText(ref, MAX_REF);
  if (rWhy) throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: ref ${rWhy}`);
  const pin: SourcePin = { source: pkg.source, ref };
  if (pkg.contentId !== undefined) {
    const cWhy = checkText(pkg.contentId, MAX_REF);
    if (cWhy) throw new UsageError(`cannot pin ${key(`${pkg.name}@${pkg.version}`)}: content id ${cWhy}`);
    pin.contentId = pkg.contentId;
  }
  out.sources[pkg.name] = pin;
  return out;
}

export function revokePins(p: PinFile, name: string): PinFile {
  const out = clonePins(p);
  delete out.registry[name];
  delete out.sources[name];
  return out;
}
