import type { CandleRow, LiveSwap } from '@invictus/contracts/internal';
import { describe, expect, it } from 'vitest';
import { type Profile, wireCandle, wireSwap } from './wire.ts';

const profile: Profile = { poolId: '1', baseIsToken0: true, decimals0: 18, decimals1: 6, places: 2 };
const swap = (amount0: string, amount1: string): LiveSwap => ({
  id: '5-2',
  time: 1_800_000_000,
  amount0,
  amount1,
  txHash: `0x${'a'.repeat(64)}`,
  sender: `0x${'b'.repeat(40)}`,
});

describe('wireSwap', () => {
  it('prices a swap by what was paid per base token, and sides it by the base leaving the pool', () => {
    expect(wireSwap(swap('-2000000000000000000', '6000000'), profile)).toMatchObject({
      side: 'buy',
      price: '3.00',
      base: '2000000000000000000',
      quote: '6000000',
      trader: `0x${'b'.repeat(40)}`,
      valueUsd: { status: 'unavailable' },
    });
    expect(wireSwap(swap('1000000000000000000', '-2900000'), profile)).toMatchObject({ side: 'sell', price: '2.90' });
  });

  it('reads the other token as the base when the pool is oriented the other way', () => {
    const flipped = { ...profile, baseIsToken0: false };
    expect(wireSwap(swap('-2000000000000000000', '6000000'), flipped)).toMatchObject({
      side: 'sell',
      base: '6000000',
      quote: '2000000000000000000',
      price: '0.33',
    });
  });

  it('shows nothing for a swap a price cannot be read from', () => {
    expect(wireSwap(swap('0', '5'), profile)).toBeUndefined();
    expect(wireSwap(swap('5', '5'), profile)).toBeUndefined();
  });
});

describe('wireCandle', () => {
  const row: CandleRow = {
    interval: '1m',
    time: 60,
    quote: { open: '2', high: '4', low: '1', close: '2' },
    volume_token0: '1',
    volume_token1: '2',
    token0_usd: null,
    token1_usd: null,
    usd_coverage: 'none',
    basis: 'swap',
    trades: 3,
  };

  it('keeps the prices when the base is token0 and inverts them, high and low swapped, when it is token1', () => {
    expect(wireCandle(row, profile)).toMatchObject({
      kind: 'traded',
      open: '2.00',
      high: '4.00',
      low: '1.00',
      close: '2.00',
    });
    expect(wireCandle(row, { ...profile, baseIsToken0: false })).toMatchObject({
      open: '0.50',
      high: '1.00',
      low: '0.25',
      close: '0.50',
    });
  });

  it('is missing, not zero, when a price cannot be inverted', () => {
    const zero = { ...row, quote: { ...row.quote, low: '0' } };
    expect(wireCandle(zero, { ...profile, baseIsToken0: false })).toMatchObject({ kind: 'missing' });
  });
});
