import type { Measured } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { percentOf, sumWorth, usdOf, worthOf } from './worth.ts';

const exact = (value: string, observedAt = 100): Measured<string> => ({ status: 'exact', value, observedAt });

describe('worth', () => {
  it('values base units at the price exactly and cuts the figure toward zero at six places', () => {
    expect(usdOf(worthOf(1n, 18, exact('3')))).toEqual({ status: 'exact', value: '0.000000', observedAt: 100 });
    expect(usdOf(worthOf(1_500_000n, 6, exact('0.3333333')))).toMatchObject({ value: '0.499999' });
  });

  it('is unvalued, with the price’s reason, when the price is not exact or stale', () => {
    expect(usdOf(worthOf(5n, 6, { status: 'unavailable', reason: 'no price yet' }))).toEqual({
      status: 'unavailable',
      reason: 'no price yet',
    });
    expect(usdOf(worthOf(5n, 6, { status: 'provisional', value: '1', observedAt: 1, source: 'x' }))).toMatchObject({
      status: 'unavailable',
    });
  });

  it('adds before it rounds, takes the oldest time and the worst state, and stays unvalued past one unvalued part', () => {
    const parts = [worthOf(1n, 7, exact('0.5', 50)), worthOf(1n, 7, { status: 'stale', value: '0.5', observedAt: 70 })];
    expect(usdOf(sumWorth(parts, 200))).toEqual({ status: 'stale', value: '0.000000', observedAt: 50 });
    const many = Array.from({ length: 4 }, () => worthOf(1n, 7, exact('0.75')));
    expect(usdOf(sumWorth(many, 200))).toMatchObject({ value: '0.000000' });
    expect(usdOf(sumWorth([...many, ...many, ...many, ...many], 200))).toMatchObject({ value: '0.000001' });
    expect(
      usdOf(sumWorth([worthOf(1n, 0, exact('2')), worthOf(1n, 0, { status: 'unavailable', reason: 'r' })], 200)),
    ).toEqual({
      status: 'unavailable',
      reason: 'r',
    });
    expect(usdOf(sumWorth([], 200))).toEqual({ status: 'exact', value: '0.000000', observedAt: 200 });
  });

  it('gives a part of a whole in percent, and none for an unvalued or empty whole', () => {
    const [one, three] = [worthOf(1n, 0, exact('1')), worthOf(3n, 0, exact('1'))];
    const whole = sumWorth([one, three], 0);
    expect(percentOf(one, whole)).toBe('25.00');
    expect(percentOf(three, whole)).toBe('75.00');
    expect(percentOf(one, sumWorth([], 0))).toBeNull();
    expect(percentOf(one, { reason: 'r' })).toBeNull();
  });
});
