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

/** String field: printable-ASCII content, then only NUL bytes to the end of the field. */
function strField(h: Uint8Array, off: number, len: number, what: string): string {
  const f = h.subarray(off, off + len);
  let end = f.indexOf(0);
  if (end < 0) end = f.length;
  for (let i = 0; i < end; i++) if (f[i]! < 0x20 || f[i]! > 0x7e) throw new TarError(`non-printable byte in ${what}`);
  for (let i = end; i < f.length; i++) if (f[i] !== 0) throw new TarError(`non-canonical ${what} field`);
  return latin1(f.subarray(0, end));
}

/** Numeric field: spaces, octal digits, then 1+ NUL/space terminators, nothing else, inside the width. */
function numField(h: Uint8Array, off: number, len: number, what: string, needDigits: boolean): bigint {
  const m = (needDigits ? /^ *([0-7]+)[\0 ]+$/ : /^ *([0-7]*)[\0 ]+$/).exec(latin1(h.subarray(off, off + len)));
  if (m === null) throw new TarError(`non-canonical ${what} field`);
  return m[1] === '' ? 0n : BigInt('0o' + m[1]);
}

function isZero(b: Uint8Array): boolean {
  for (const x of b) if (x !== 0) return false;
  return true;
}

/** Validate every header field is canonically encoded; returns the size. */
function checkHeader(h: Uint8Array): bigint {
  if (latin1(h.subarray(257, 265)) !== 'ustar\x0000') throw new TarError('unsupported header magic');
  for (const [off, len, what] of [[100, 8, 'mode'], [108, 8, 'uid'], [116, 8, 'gid'], [136, 12, 'mtime'], [329, 8, 'devmajor'], [337, 8, 'devminor']] as const) {
    numField(h, off, len, what, false);
  }
  strField(h, 265, 32, 'uname');
  strField(h, 297, 32, 'gname');
  if (!isZero(h.subarray(500, 512))) throw new TarError('non-zero header padding');
  const sum = numField(h, 148, 8, 'checksum', true);
  let calc = 0;
  for (let i = 0; i < BLOCK; i++) calc += i >= 148 && i < 156 ? 0x20 : h[i]!;
  if (BigInt(calc) !== sum) throw new TarError('header checksum mismatch');
  return numField(h, 124, 12, 'size', true);
}

interface Meta {
  path?: string;
  size?: number;
}

/** Strict pax parser: exact `<len> key=value\n` records, printable ASCII, whitelisted keys. */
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
    for (let i = pos; i < pos + len - 1; i++) if (data[i]! < 0x20 || data[i]! > 0x7e) throw new TarError('non-printable byte in pax record');
    const rec = latin1(data.subarray(sp + 1, pos + len - 1));
    const eq = rec.indexOf('=');
    if (eq < 1) throw new TarError('bad pax record');
    const key = rec.slice(0, eq);
    const val = rec.slice(eq + 1);
    if (!/^[A-Za-z0-9._]+$/.test(key)) throw new TarError('bad pax key');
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
  // Fold-aware: `.. `, `...`, `. ` and ` ` become `.`/`..`/empty once Windows drops trailing dots/spaces.
  const bad = (s: string): boolean => !SEG.test(s) || s.includes('\\') || s.replace(/[. ]+$/, '') === '';
  const bad83 = (s: string): boolean => /~[0-9]/.test(s) || s.includes(':'); // 8.3 short names, drive letters / NTFS streams
  if (bad(first)) throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
  if (isDir && segs.length > 0 && segs[segs.length - 1] === '') segs.pop();
  if (segs.length === 0 && !isDir) throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
  if (segs.some((x) => bad(x) || bad83(x))) throw new TarError(`non-canonical path: ${JSON.stringify(raw)}`);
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
  for (const w of wanted) {
    // pacote renames X/.gitignore to X/.npmignore while extracting registry tarballs.
    // Folded: on macOS/Windows `.NPMignore`, `.npmignore.` and `.npmignore ` are that same file.
    if (/(^|\/)\.(npm|git)ignore$/.test(fold(w))) throw new TarError(`wanted path is an ignore file: ${w}`);
  }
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
    const hdrSize = checkHeader(h);
    const type = String.fromCharCode(h[156]!);
    const isMeta = type === 'x';
    const isFile = type === '0' || type === '\0' || type === '7';
    const isDir = type === '5';
    if (!isMeta && !isFile && !isDir) throw new TarError(`unsupported entry type ${JSON.stringify(type)}`);

    let size: number;
    if (isMeta) {
      if (pending !== null) throw new TarError('more than one pax header for an entry');
      if (hdrSize <= 0n || hdrSize > BigInt(MAX_META)) throw new TarError('invalid metadata entry size');
      size = Number(hdrSize);
    } else {
      if (pending?.size !== undefined && BigInt(pending.size) !== hdrSize) throw new TarError('pax size differs from header size');
      if (hdrSize > BigInt(limits.maxEntryBytes)) throw new TarError('entry exceeds maxEntryBytes');
      if (isDir && hdrSize !== 0n) throw new TarError('directory with non-zero size');
      size = Number(hdrSize);
    }
    total += size;
    if (total > limits.maxTotalBytes) throw new TarError('archive exceeds maxTotalBytes');
    const dataStart = pos + BLOCK;
    if (dataStart + size > buf.length) throw new TarError('truncated entry data');
    const data = buf.subarray(dataStart, dataStart + size);
    pos = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    // Checked on pax headers too: tar 6 drops a pax header with a linkname or empty name and then
    // reads the next header's own name, so a lax check here would let the two disagree.
    if (strField(h, 157, 100, 'linkname') !== '') throw new TarError('link name on file, directory or pax header');
    let name = strField(h, 0, 100, 'name');
    if (name === '') throw new TarError('empty entry name');
    const prefix = strField(h, 345, 155, 'prefix');
    if (prefix !== '') name = `${prefix}/${name}`;

    if (isMeta) {
      pending = parsePax(data);
      continue;
    }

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
