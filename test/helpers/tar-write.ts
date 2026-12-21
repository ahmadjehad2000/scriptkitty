import { gzipSync } from 'node:zlib';

export interface RawEntry {
  name: string;
  /** Single char typeflag; default '0'. */
  typeflag?: string;
  data?: Uint8Array | string;
  /** Declared size written to the header, independent of `data` (octal). */
  declaredSize?: number;
  /** Raw 12-byte size field (overrides declaredSize), e.g. GNU base-256. */
  rawSizeField?: Uint8Array;
  linkname?: string;
  /** Raw 8-byte magic+version at offset 257 (default `ustar\0` + `00`). */
  magic?: string;
  /** ustar prefix field (offset 345). */
  prefix?: string;
  /** Write a wrong checksum. */
  badChecksum?: boolean;
}

const enc = new TextEncoder();
const bytes = (d: Uint8Array | string | undefined): Uint8Array => (d === undefined ? new Uint8Array(0) : typeof d === 'string' ? enc.encode(d) : d);

function put(buf: Uint8Array, off: number, s: string, max: number): void {
  const b = enc.encode(s);
  buf.set(b.subarray(0, max), off);
}

/** One tar entry: 512-byte header + data padded to a 512 multiple. */
export function tarEntry(e: RawEntry): Uint8Array {
  const data = bytes(e.data);
  const h = new Uint8Array(512);
  put(h, 0, e.name, 100);
  put(h, 100, '0000644\0', 8);
  put(h, 108, '0000000\0', 8);
  put(h, 116, '0000000\0', 8);
  if (e.rawSizeField !== undefined) h.set(e.rawSizeField.subarray(0, 12), 124);
  else put(h, 124, (e.declaredSize ?? data.length).toString(8).padStart(11, '0') + '\0', 12);
  put(h, 136, '00000000000\0', 12);
  h.fill(0x20, 148, 156);
  h[156] = (e.typeflag ?? '0').charCodeAt(0);
  if (e.linkname !== undefined) put(h, 157, e.linkname, 100);
  put(h, 257, e.magic ?? 'ustar\x0000', 8);
  if (e.prefix !== undefined) put(h, 345, e.prefix, 155);
  let sum = 0;
  for (const b of h) sum += b;
  if (e.badChecksum === true) sum += 1;
  put(h, 148, sum.toString(8).padStart(6, '0') + '\0 ', 8);
  const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
  padded.set(data);
  const out = new Uint8Array(512 + padded.length);
  out.set(h);
  out.set(padded, 512);
  return out;
}

/** A pax extended-header record "<len> key=value\n". */
export function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let len = body.length + 1;
  while (String(len).length + body.length !== len) len = String(len).length + body.length;
  return `${len}${body}`;
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Uncompressed tar with two terminating zero blocks. */
export function writeTar(
  files: Record<string, string | Uint8Array>,
  opts: { prefix?: string; extraEntries?: RawEntry[] } = {},
): Uint8Array {
  const prefix = opts.prefix ?? 'package/';
  const parts = Object.entries(files).map(([n, d]) => tarEntry({ name: prefix + n, data: d }));
  for (const e of opts.extraEntries ?? []) parts.push(tarEntry(e));
  parts.push(new Uint8Array(1024));
  return concat(parts);
}

export function writeTarGz(
  files: Record<string, string | Uint8Array>,
  opts: { prefix?: string; extraEntries?: RawEntry[] } = {},
): Uint8Array {
  return new Uint8Array(gzipSync(writeTar(files, opts)));
}

/** Recompute the checksum of the header at the start of `e` in place. `eightDigits` writes no terminator. */
export function refix(e: Uint8Array, eightDigits = false): Uint8Array {
  const h = e.subarray(0, 512);
  h.fill(0x20, 148, 156);
  let s = 0;
  for (const b of h) s += b;
  const str = eightDigits ? s.toString(8).padStart(8, '0') : s.toString(8).padStart(6, '0') + '\0 ';
  for (let i = 0; i < 8; i++) h[148 + i] = str.charCodeAt(i);
  return e;
}

/** Overwrite header bytes at `off` and re-checksum. */
export function patch(e: Uint8Array, off: number, s: string, eightDigits = false): Uint8Array {
  for (let i = 0; i < s.length; i++) e[off + i] = s.charCodeAt(i);
  return refix(e, eightDigits);
}
