import { describe, expect, it } from 'vitest';
import { type AnyMeasured, exactValue, shownNumber, shownValue } from './measured.ts';

const at = 1_792_108_800;

describe('measured values', () => {
  it('reads an exact value as exact and shown, in either shape', () => {
    for (const measured of [
      { status: 'exact', value: '5', observedAt: at },
      { status: 'ok', value: '5', observedAt: at },
    ] as const) {
      expect([exactValue(measured), shownValue(measured)]).toEqual(['5', '5']);
    }
  });

  it('shows a stale or provisional value but never calls it exact', () => {
    expect([
      exactValue({ status: 'stale', value: '5', observedAt: at }),
      shownValue({ status: 'stale', value: '5', observedAt: at }),
    ]).toEqual([null, '5']);
    const provisional = { status: 'provisional', value: '5', observedAt: at, source: 'dexscreener' } as const;
    expect([exactValue(provisional), shownValue(provisional)]).toEqual([null, '5']);
  });

  it('has no value to show when it is disputed, unavailable or unknown, so nothing reads as zero', () => {
    const disputed: AnyMeasured<string> = {
      status: 'disputed',
      values: [
        { value: '5', source: 'a' },
        { value: '6', source: 'b' },
      ],
      observedAt: at,
    };
    const missing: AnyMeasured<string>[] = [
      disputed,
      { status: 'unavailable', reason: 'not read' },
      { status: 'unknown' },
    ];
    for (const measured of missing) {
      expect([exactValue(measured), shownValue(measured)]).toEqual([null, null]);
    }
  });

  it('turns a shown decimal into a number for drawing, and nothing into null', () => {
    expect(shownNumber({ status: 'stale', value: '1.5', observedAt: at })).toBe(1.5);
    expect(shownNumber({ status: 'unavailable', reason: 'not read' })).toBeNull();
    expect(shownNumber(undefined)).toBeNull();
  });
});
