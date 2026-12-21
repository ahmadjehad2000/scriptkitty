import { posix } from 'node:path';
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
}

const DEFAULT_LIMITS: TarLimits = { maxEntryBytes: 10 * 1024 * 1024, maxTotalBytes: 200 * 1024 * 1024 };
const BLOCK = 512;

const latin1 = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1');

function cstr(b: Uint8Array): string {
  const nul = b.indexOf(0);
  return latin1(nul < 0 ? b : b.subarray(0, nul));
}

function isZero(b: Uint8Array): boolean {
  for (const x of b) if (x !== 0) return false;
  return true;
}

function parseOctal(field: Uint8Array, what: string): number {
  const s = cstr(field).trim();
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s) || s.length > 15) throw new TarError(`invalid ${what} field`);
  return parseInt(s, 8);
}

/** Header size: octal, or GNU base-256 when the high bit is set. Returns a bigint (may be huge). */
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
  const stored = parseOctal(h.subarray(148, 156), 'checksum');
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
  return sum === stored;
}

interface Pax {
  path?: string;
  size?: number;
}

function parsePax(data: Uint8Array): Pax {
  const out: Pax = {};
  let pos = 0;
  while (pos < data.length) {
    const sp = data.indexOf(0x20, pos);
    if (sp < 0) throw new TarError('bad pax record');
    const lenStr = latin1(data.subarray(pos, sp));
    if (!/^[0-9]{1,9}$/.test(lenStr)) throw new TarError('bad pax record length');
    const len = parseInt(lenStr, 10);
    if (len <= sp - pos + 1 || pos + len > data.length) throw new TarError('bad pax record length');
    let rec = latin1(data.subarray(sp + 1, pos + len));
    if (rec.endsWith('\n')) rec = rec.slice(0, -1);
    const eq = rec.indexOf('=');
    if (eq < 0) throw new TarError('bad pax record');
    const key = rec.slice(0, eq);
    const val = rec.slice(eq + 1);
    if (key === 'path') out.path = val;
    else if (key === 'size') {
      if (!/^[0-9]{1,15}$/.test(val)) throw new TarError('bad pax size');
      out.size = parseInt(val, 10);
    }
    pos += len;
  }
  return out;
}

/**
 * Strip the first path segment and validate. Null = drop the entry.
 * Only printable ASCII, no NUL/backslash, no absolute or `..` paths, no directories.
 */
function sanitize(raw: string): string | null {
  if (raw === '' || !/^[\x20-\x7e]+$/.test(raw) || raw.includes('\\') || raw.startsWith('/')) return null;
  const n = posix.normalize(raw);
  if (n.startsWith('/') || n.endsWith('/') || n === '..' || n.startsWith('../')) return null;
  const segs = n.split('/');
  segs.shift();
  if (segs.length === 0 || segs.some((s) => s === '' || s === '.' || s === '..')) return null;
  return segs.join('/');
}

/**
 * Read selected regular files from an npm tarball. Bounded and defensive: any malformed
 * or over-limit input throws TarError; unsafe entries are silently dropped.
 */
export function readTarGz(
  gz: Uint8Array,
  wanted: ReadonlySet<string>,
  limits: TarLimits = DEFAULT_LIMITS,
): Map<string, Uint8Array> {
  let buf: Uint8Array;
  try {
    buf = gunzipSync(gz, { maxOutputLength: Math.max(1, 2 * limits.maxTotalBytes + (1 << 20)) });
  } catch (e) {
    throw new TarError(`gunzip failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const out = new Map<string, Uint8Array>();
  let pos = 0;
  let total = 0;
  let pendPath: string | undefined;
  let pendLong: string | undefined;
  let pendSize: number | undefined;

  while (pos < buf.length) {
    if (buf.length - pos < BLOCK) {
      if (isZero(buf.subarray(pos))) break;
      throw new TarError('truncated header');
    }
    const h = buf.subarray(pos, pos + BLOCK);
    if (isZero(h)) {
      if (pos + 2 * BLOCK > buf.length || isZero(buf.subarray(pos + BLOCK, pos + 2 * BLOCK))) break;
      pos += BLOCK;
      continue;
    }
    if (!checksumOk(h)) throw new TarError('header checksum mismatch');
    const declared = pendSize !== undefined ? BigInt(pendSize) : parseSize(h.subarray(124, 136));
    if (declared > BigInt(limits.maxEntryBytes)) throw new TarError('entry exceeds maxEntryBytes');
    const size = Number(declared);
    total += size;
    if (total > limits.maxTotalBytes) throw new TarError('archive exceeds maxTotalBytes');
    const dataStart = pos + BLOCK;
    if (dataStart + size > buf.length) throw new TarError('truncated entry data');
    const data = buf.subarray(dataStart, dataStart + size);
    pos = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    const type = String.fromCharCode(h[156]!);
    if (type === 'x') {
      const p = parsePax(data);
      pendPath = p.path;
      pendSize = p.size;
      continue;
    }
    if (type === 'g' || type === 'K') continue;
    if (type === 'L') {
      pendLong = cstr(data);
      continue;
    }

    let name = cstr(h.subarray(0, 100));
    if (cstr(h.subarray(257, 262)) === 'ustar') {
      const prefix = cstr(h.subarray(345, 500));
      if (prefix !== '') name = `${prefix}/${name}`;
    }
    const raw = pendPath ?? pendLong ?? name;
    pendPath = pendLong = pendSize = undefined;

    const path = sanitize(raw);
    if (path === null) continue;
    // A later entry replaces an earlier one at the same path (tar extraction semantics).
    out.delete(path);
    if ((type === '0' || type === '\0') && wanted.has(path)) out.set(path, data.slice());
  }
  return out;
}
