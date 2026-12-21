import { SEVERITY, UsageError } from '../core/model.js';
import type { FindingKind, PmId, Report, Severity } from '../core/model.js';

const PMS: readonly PmId[] = ['npm', 'pnpm', 'yarn-classic', 'yarn-berry', 'bun', 'deno'];
const SEVERITIES: readonly Severity[] = ['high', 'warn', 'info'];
const SUMMARY_KEYS = ['deps', 'scripted', 'changed', 'new', 'unverifiable', 'pending', 'incomplete'];

function q(s: string): string {
  const c = s.length > 60 ? `${s.slice(0, 59)}…` : s;
  return JSON.stringify(c);
}

function fail(path: string, msg: string): never {
  throw new UsageError(`invalid report at ${path}: ${msg}`);
}

function obj(x: unknown, path: string): Record<string, unknown> {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) fail(path, 'expected object');
  return x as Record<string, unknown>;
}

function keys(o: Record<string, unknown>, path: string, required: string[], optional: string[] = []): void {
  for (const k of Object.keys(o)) {
    if (!required.includes(k) && !optional.includes(k)) fail(path, `unknown key ${q(k)}`);
  }
  for (const k of required) {
    if (!Object.prototype.hasOwnProperty.call(o, k)) fail(path, `missing key ${q(k)}`);
  }
}

function str(v: unknown, path: string): string {
  if (typeof v !== 'string') fail(path, 'expected string');
  return v;
}

function count(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) fail(path, 'expected non-negative integer');
  return v;
}

export function validateReport(x: unknown): Report {
  const top = obj(x, 'report');
  keys(top, 'report', ['schemaVersion', 'tool', 'lockfiles', 'summary', 'findings'], ['meta']);
  if (top.schemaVersion !== 1) fail('report.schemaVersion', 'expected 1');

  const tool = obj(top.tool, 'report.tool');
  keys(tool, 'report.tool', ['name', 'version']);
  if (tool.name !== 'scriptkitty') fail('report.tool.name', 'expected "scriptkitty"');
  str(tool.version, 'report.tool.version');

  if (!Array.isArray(top.lockfiles)) fail('report.lockfiles', 'expected array');
  top.lockfiles.forEach((l: unknown, i) => {
    const p = `report.lockfiles[${i}]`;
    const lo = obj(l, p);
    keys(lo, p, ['path', 'pm']);
    str(lo.path, `${p}.path`);
    if (!PMS.includes(lo.pm as PmId)) fail(`${p}.pm`, 'unknown package manager');
  });

  const sum = obj(top.summary, 'report.summary');
  keys(sum, 'report.summary', SUMMARY_KEYS);
  for (const k of SUMMARY_KEYS) count(sum[k], `report.summary.${k}`);

  if (!Array.isArray(top.findings)) fail('report.findings', 'expected array');
  top.findings.forEach((f: unknown, i) => {
    const p = `report.findings[${i}]`;
    const fo = obj(f, p);
    keys(fo, p, ['kind', 'severity', 'name', 'detail'], ['version', 'fromVersion', 'lockfile', 'line', 'digest', 'opaque']);
    if (typeof fo.kind !== 'string' || !Object.prototype.hasOwnProperty.call(SEVERITY, fo.kind)) {
      fail(`${p}.kind`, 'unknown finding kind');
    }
    if (!SEVERITIES.includes(fo.severity as Severity)) fail(`${p}.severity`, 'unknown severity');
    if (fo.severity !== SEVERITY[fo.kind as FindingKind]) fail(`${p}.severity`, 'does not match kind');
    str(fo.name, `${p}.name`);
    str(fo.detail, `${p}.detail`);
    for (const k of ['version', 'fromVersion', 'lockfile', 'digest']) {
      if (fo[k] !== undefined) str(fo[k], `${p}.${k}`);
    }
    if (fo.line !== undefined && (typeof fo.line !== 'number' || !Number.isSafeInteger(fo.line) || fo.line < 1)) {
      fail(`${p}.line`, 'expected positive integer');
    }
    if (fo.opaque !== undefined && typeof fo.opaque !== 'boolean') fail(`${p}.opaque`, 'expected boolean');
  });

  if (top.meta !== undefined) {
    const m = obj(top.meta, 'report.meta');
    keys(m, 'report.meta', [], ['pinFileChanged']);
    if (m.pinFileChanged !== undefined && typeof m.pinFileChanged !== 'boolean') {
      fail('report.meta.pinFileChanged', 'expected boolean');
    }
  }
  return top as unknown as Report;
}
