import { describe, expect, it } from 'vitest';
import { UsageError, SEVERITY } from '../../src/core/model.js';
import type { Finding, FindingKind } from '../../src/core/model.js';
import { exitCode, parseFailOn } from '../../src/core/policy.js';

const f = (kind: FindingKind): Finding => ({ kind, severity: SEVERITY[kind], name: 'x', detail: '' });
const DEFAULT = ['CHANGED_APPROVED', 'NEW_SCRIPTED', 'UNVERIFIABLE'];

describe('parseFailOn', () => {
  it('undefined and none -> empty', () => {
    expect(parseFailOn(undefined).size).toBe(0);
    expect(parseFailOn('none').size).toBe(0);
  });
  it('true and empty -> default set', () => {
    expect([...parseFailOn(true)].sort()).toEqual(DEFAULT);
    expect([...parseFailOn('')].sort()).toEqual(DEFAULT);
  });
  it('ignores empty tokens; whitespace-only is the default set', () => {
    expect([...parseFailOn('changed,')]).toEqual(['CHANGED_APPROVED']);
    expect([...parseFailOn('  ')].sort()).toEqual(DEFAULT);
  });
  it('R32: only empty tokens (`,`, `, ,`) is the default set, not none', () => {
    expect([...parseFailOn(',')].sort()).toEqual(DEFAULT);
    expect([...parseFailOn(', ,')].sort()).toEqual(DEFAULT);
    expect(parseFailOn('none,').size).toBe(0);
  });
  it('maps tokens, trims spaces', () => {
    expect([...parseFailOn(' changed , pending,incomplete ')].sort()).toEqual(['CHANGED_APPROVED', 'INCOMPLETE', 'PENDING']);
    expect([...parseFailOn('new,unverifiable')].sort()).toEqual(['NEW_SCRIPTED', 'UNVERIFIABLE']);
  });
  it('any -> all high and warn kinds, combinable', () => {
    const any = ['CHANGED_APPROVED', 'INCOMPLETE', 'NEW_SCRIPTED', 'PENDING', 'UNVERIFIABLE'];
    expect([...parseFailOn('any')].sort()).toEqual(any);
    expect([...parseFailOn('any,new')].sort()).toEqual(any);
  });
  it('unknown token -> UsageError naming a quoted, clipped token', () => {
    expect(() => parseFailOn('changed,bogus')).toThrow(UsageError);
    expect(() => parseFailOn('changed,bogus')).toThrow('"bogus"');
    const evil = () => parseFailOn('x\n::error::' + 'y'.repeat(100));
    expect(evil).toThrow(UsageError);
    expect(evil).not.toThrow(/\n/);
    expect(evil).not.toThrow('y'.repeat(41));
  });
});

describe('exitCode', () => {
  const on = parseFailOn(true);
  it('report-only is always 0', () => {
    expect(exitCode([f('NEW_SCRIPTED'), f('INCOMPLETE')], new Set())).toBe(0);
  });
  it('INCOMPLETE with failOn -> 3', () => {
    expect(exitCode([f('INCOMPLETE')], on)).toBe(3);
  });
  it('NEW + INCOMPLETE -> 1', () => {
    expect(exitCode([f('INCOMPLETE'), f('NEW_SCRIPTED')], on)).toBe(1);
  });
  it('PENDING under default failOn -> 0; under pending -> 1', () => {
    expect(exitCode([f('PENDING')], on)).toBe(0);
    expect(exitCode([f('PENDING')], parseFailOn('pending'))).toBe(1);
  });
  it('INCOMPLETE in failOn -> 1', () => {
    expect(exitCode([f('INCOMPLETE')], parseFailOn('incomplete'))).toBe(1);
  });
  it('no findings -> 0', () => {
    expect(exitCode([], on)).toBe(0);
  });
});
