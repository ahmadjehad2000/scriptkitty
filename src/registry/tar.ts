import { constants as bufferConstants } from 'node:buffer';
import { gunzipSync } from 'node:zlib';

export class TarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TarError';
  }
}

export interface TarLimits {
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxEntries?: number;
}

const DEFAULT_LIMITS: Required<TarLimits> = {
  maxEntryBytes: 10 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
  maxEntries: 20000,
};
const BLOCK = 512;
const MAX_META = 1024 * 1024;
const PAX_KEYS = new Set(['path', 'size', 'mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'comment']);

const latin1 = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1');

function cstr(b: Uint8Array): string {
  const nul = b.indexOf(0);
  return latin1(nul < 0 ? b : b.subarray(0, nul));
}

function isZero(b: Uint8Array): boolean {
  for (const x of b) if (x !== 0) return false;
  return true;
}

/** Header size: octal, or GNU base-256 when the high bit is set. May be huge, hence bigint. */
function parseSize(field: Uint8Array): bigint {
  if ((field[0]! & 0x80) !== 0) {
    if ((field[0]! & 0x40) !== 0) throw new TarError('negative size');
    let v = BigInt(field[0]! & 0x3f);
    for (let i = 1; i < field.length; i++) v = (v << 8n) | BigInt(field[i]!);
    return v;
  }
  const s = cstr(field).trim();
  if (s === '') return 0n;
  if (!/^[0-7]+$/.test(s)) throw new TarError('invalid size field');
  return BigInt('0o' + s);
}

function checksumOk(h: Uint8Array): boolean {
  const s = cstr(h.subarray(148, 156)).trim();
  if (!/^[0-7]{1,12}$/.test(s)) throw new TarError('invalid checksum field');
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
  return sum === parseInt(s, 8);
}

interface Meta {
  path?: string;
  size?: number;
}

/** Strict pax parser: exact `<len> key=value\n` records, whitelisted keys, no NUL/newline in values. */
function parsePax(data: Uint8Array): Meta {
  const out: Meta = {};
  let pos = 0;
  while (pos < data.length) {
    const sp = data.indexOf(0x20, pos);
    if (sp < 0) throw new TarError('bad pax record');
    const lenStr = latin1(data.subarray(pos, sp));
    if (!/^[1-9][0-9]{0,8}$/.test(lenStr)) throw new TarError('bad pax record length');
    const len = parseInt(lenStr, 10);
    if (len < sp - pos + 4 || pos + len > data.length) throw new TarError('bad pax record length');
    if (data[pos + len - 1] !== 0x0a) throw new TarError('pax record not newline-terminated');
    const rec = latin1(data.subarray(sp + 1, pos + len - 1));
    const eq = rec.indexOf('=');
    if (eq < 1) throw new TarError('bad pax record');
    const key = rec.slice(0, eq);
    const val = rec.slice(eq + 1);
    if (val.includes('\0') || val.includes('\n')) throw new TarError('pax value contains NUL or newline');
    if (key === 'path') out.path = val;
    else if (key === 'size') {
      if (!/^[0-9]{1,15}$/.test(val)) throw new TarError('bad pax size');
      out.size = parseInt(val, 10);
    } else if (!PAX_KEYS.has(key) && !key.startsWith('SCHILY.') && !key.startsWith('LIBARCHIVE.')) {
      throw new TarError(`unsupported pax key: ${key}`);
    }
    pos += len;
  }
  return out;
}

const SEG = /^[\x20-\x7e]+$/;

/** Canonical check on the RAW name; returns the path below the stripped first segment ('' for a bare top dir). */
function canonical(raw: string, isDir: boolean): string {
  if (raw === '') throw new TarError('empty path');
  const segs = raw.split('/');
  const first = segs.shift()!;
  const bad = (s: string): boolean => !SEG.test(s) || s.includes('\\') || s === '.' || s === '..';
  if (bad(first)) throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
  if (isDir && segs.length > 0 && segs[segs.length - 1] === '') segs.pop();
  if (segs.length === 0 && !isDir) throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
  if (segs.some(bad)) throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
  return segs.join('/');
}

const fold = (p: string): string =>
  p
    .toLowerCase()
    .split('/')
    .map((s) => s.replace(/[. ]+$/, ''))
    .join('/');

/**
 * Strict canonical validator + reader for npm tarballs. Returns wanted regular files only if the
 * whole archive is plain and unambiguous (no links, no odd headers, no path or case collisions);
 * anything else throws TarError. It never emulates extractor quirks.
 */
export function readTarGz(
  gz: Uint8Array,
  wanted: ReadonlySet<string>,
  limits: TarLimits = DEFAULT_LIMITS,
): Map<string, Uint8Array> {
  const maxEntries = limits.maxEntries ?? DEFAULT_LIMITS.maxEntries;
  let buf: Uint8Array;
  try {
    buf = gunzipSync(gz, {
      maxOutputLength: Math.max(1, Math.min(2 * limits.maxTotalBytes + (1 << 20), bufferConstants.MAX_LENGTH)),
    });
  } catch (e) {
    throw new TarError(`gunzip failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const out = new Map<string, Uint8Array>();
  const files = new Set<string>();
  const dirs = new Set<string>();
  let pos = 0;
  let total = 0;
  let count = 0;
  let pending: Meta | null = null;

  while (pos < buf.length) {
    if (buf.length - pos < BLOCK) {
      if (isZero(buf.subarray(pos))) break;
      throw new TarError('truncated header');
    }
    const h = buf.subarray(pos, pos + BLOCK);
    if (isZero(h)) {
      if (!isZero(buf.subarray(pos))) throw new TarError('data after end of archive');
      break;
    }
    if (++count > maxEntries) throw new TarError('too many entries');
    if (latin1(h.subarray(257, 265)) !== 'ustar\x0000') throw new TarError('unsupported header magic');
    if (!checksumOk(h)) throw new TarError('header checksum mismatch');
    const type = String.fromCharCode(h[156]!);
    const isMeta = type === 'x' || type === 'L';
    const isFile = type === '0' || type === '\0' || type === '7';
    const isDir = type === '5';
    if (!isMeta && !isFile && !isDir) throw new TarError(`unsupported entry type ${JSON.stringify(type)}`);

    const hdrSize = parseSize(h.subarray(124, 136));
    let size: number;
    if (isMeta) {
      if (hdrSize <= 0n || hdrSize > BigInt(MAX_META)) throw new TarError('invalid metadata entry size');
      size = Number(hdrSize);
    } else {
      const eff = pending?.size !== undefined ? BigInt(pending.size) : hdrSize;
      if (eff > BigInt(limits.maxEntryBytes)) throw new TarError('entry exceeds maxEntryBytes');
      if (isDir && eff !== 0n) throw new TarError('directory with non-zero size');
      size = Number(eff);
    }
    total += size;
    if (total > limits.maxTotalBytes) throw new TarError('archive exceeds maxTotalBytes');
    const dataStart = pos + BLOCK;
    if (dataStart + size > buf.length) throw new TarError('truncated entry data');
    const data = buf.subarray(dataStart, dataStart + size);
    pos = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (isMeta) {
      pending ??= {};
      if (type === 'x') {
        const p = parsePax(data);
        if (p.path !== undefined) pending.path = p.path;
        if (p.size !== undefined) pending.size = p.size;
      } else {
        let name = latin1(data);
        if (name.endsWith('\0')) name = name.slice(0, -1);
        if (name.includes('\0')) throw new TarError('NUL in long name');
        pending.path = name;
      }
      continue;
    }

    if (cstr(h.subarray(157, 257)) !== '') throw new TarError('link name on file or directory');
    let name = cstr(h.subarray(0, 100));
    if (name === '') throw new TarError('empty entry name');
    const prefix = cstr(h.subarray(345, 500));
    if (prefix !== '') name = `${prefix}/${name}`;
    const raw = pending?.path ?? name;
    pending = null;

    if (isDir) {
      const d = canonical(raw, true);
      if (d !== '') dirs.add(fold(d));
      continue;
    }
    if (raw.endsWith('/')) throw new TarError('file name ends with slash');
    const path = canonical(raw, false);
    const key = fold(path);
    if (files.has(key)) throw new TarError(`duplicate or colliding path: ${JSON.stringify(path)}`);
    files.add(key);
    if (wanted.has(path)) out.set(path, data.slice());
  }
  if (pending !== null) throw new TarError('metadata entry without a following entry');

  // A file may not also be a directory (or a parent of another path).
  const parents = new Set<string>();
  for (const k of [...files, ...dirs]) {
    for (let i = k.indexOf('/'); i >= 0; i = k.indexOf('/', i + 1)) parents.add(k.slice(0, i));
  }
  for (const k of files) if (dirs.has(k) || parents.has(k)) throw new TarError('path is both file and directory');
  return out;
}
