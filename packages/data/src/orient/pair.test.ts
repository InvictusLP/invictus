import { createRatio, createTokenIdentity } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { type Candidate, orient, reorient } from './pair.ts';

const token = (n: number) =>
  createTokenIdentity({ kind: 'address', chain: 'eip155:1', value: `0x${n.toString(16).padStart(40, '0')}` });
const candidate = (n: number, over: Partial<Candidate> = {}): Candidate => ({
  token: token(n),
  anchor: null,
  hopDistance: null,
  liquidityUsd: createRatio(0n, 1n),
  activePools: 0,
  ...over,
});

describe('orient', () => {
  it('quotes in the anchor with the lower tier', () => {
    const usdc = candidate(1, { anchor: { tier: 'stable', rank: 1 } });
    const weth = candidate(2, { anchor: { tier: 'native', rank: 1 } });
    expect(orient(weth, usdc)).toMatchObject({ quote: usdc.token, base: weth.token, reason: 'anchor_tier' });
  });

  it('prefers an anchor over a token that is none', () => {
    const anchor = candidate(2, { anchor: { tier: 'equity', rank: 9 } });
    expect(orient(candidate(1), anchor)).toMatchObject({ quote: anchor.token, reason: 'anchor_tier' });
  });

  it('breaks a tier tie by rank', () => {
    const a = candidate(1, { anchor: { tier: 'stable', rank: 2 } });
    const b = candidate(2, { anchor: { tier: 'stable', rank: 1 } });
    expect(orient(a, b)).toMatchObject({ quote: b.token, reason: 'anchor_rank' });
  });

  it('then follows USD reachability, hop distance, liquidity, pool count and address', () => {
    expect(orient(candidate(1), candidate(2, { hopDistance: 2 }))).toMatchObject({ reason: 'usd_reachability' });
    expect(orient(candidate(1, { hopDistance: 2 }), candidate(2, { hopDistance: 1 }))).toMatchObject({
      quote: token(2),
      reason: 'usd_hop_distance',
    });
    expect(orient(candidate(1), candidate(2, { liquidityUsd: createRatio(5n, 1n) }))).toMatchObject({
      quote: token(2),
      reason: 'verified_liquidity',
    });
    expect(orient(candidate(1), candidate(2, { activePools: 3 }))).toMatchObject({
      quote: token(2),
      reason: 'active_pool_count',
    });
    expect(orient(candidate(2), candidate(1))).toMatchObject({ quote: token(1), reason: 'address_order' });
  });

  it('refuses the same token before ranking, whatever its other fields say', () => {
    expect(() => orient(candidate(1), candidate(1, { activePools: 9 }))).toThrow(RangeError);
  });

  it('gives the same answer in either argument order', () => {
    const a = candidate(1, { liquidityUsd: createRatio(7n, 2n) });
    const b = candidate(2, { liquidityUsd: createRatio(9n, 2n) });
    expect(orient(a, b)).toEqual(orient(b, a));
  });

  it('orders Solana mints that differ only by case, in either argument order', () => {
    const mint = (value: string) =>
      candidate(1, {
        token: createTokenIdentity({ kind: 'mint', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', value }),
      });
    const upper = mint('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    const lower = mint('ePjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    expect(orient(upper, lower)).toEqual(orient(lower, upper));
    expect(orient(upper, lower)).toMatchObject({ quote: upper.token, reason: 'address_order' });
  });
});

describe('reorient', () => {
  const a = candidate(1);
  const b = candidate(2);

  it('returns no change when the quote holds', () => {
    const current = orient(a, b);
    expect(reorient(current, a, b, 4)).toEqual({ orientation: current, change: null });
  });

  it('returns an orientation_changes record when a registry change flips the quote', () => {
    const current = orient(a, b);
    const anchored = candidate(2, { anchor: { tier: 'stable', rank: 1 } });
    const { orientation, change } = reorient(current, a, anchored, 5);
    expect(orientation.quote).toEqual(anchored.token);
    expect(change).toEqual({ oldQuote: current.quote, newQuote: anchored.token, registryVersion: 5 });
  });
});
