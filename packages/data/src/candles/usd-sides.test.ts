import type { Measured } from '@invictus/contracts';
import { createRatio, formatRatio, type Ratio } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { usdPrices } from './usd-sides.ts';

const q = (status: 'exact' | 'stale', n: bigint): Measured<Ratio> => ({
  status,
  value: createRatio(n, 1n),
  observedAt: 1,
});
const text = (r: Ratio) => formatRatio(r, 4, 'floor');

describe('usdPrices', () => {
  it('prices token0 through the pool price when token1 is the quote', () => {
    const p = usdPrices(createRatio(3n, 1n), { side: 'token1', price: q('exact', 2n) });
    expect(p && [text(p.token0), text(p.token1)]).toEqual(['6.0000', '2.0000']);
  });
  it('prices token1 through the pool price when token0 is the quote', () => {
    const p = usdPrices(createRatio(4n, 1n), { side: 'token0', price: q('exact', 8n) });
    expect(p && [text(p.token0), text(p.token1)]).toEqual(['8.0000', '2.0000']);
  });
  it('gives nothing for a price that is not exact or a pool price of zero', () => {
    expect(usdPrices(createRatio(1n, 1n), { side: 'token1', price: q('stale', 1n) })).toBeNull();
    expect(
      usdPrices(createRatio(1n, 1n), { side: 'token1', price: { status: 'unavailable', reason: 'x' } }),
    ).toBeNull();
    expect(usdPrices(createRatio(0n, 1n), { side: 'token0', price: q('exact', 1n) })).toBeNull();
  });
});
