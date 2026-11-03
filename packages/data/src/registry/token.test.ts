import { createAmount, createChainId, createTokenIdentity } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { assetKey, firstSightRows, type Listing, sumHoldings, trustOf } from './token.ts';

const usdc = createTokenIdentity({
  kind: 'address',
  chain: 'eip155:1',
  value: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
});
const lookalike = createTokenIdentity({
  kind: 'address',
  chain: 'eip155:1',
  value: '0x0000000000000000000000000000000000c0ffee',
});
const weth = createTokenIdentity({
  kind: 'address',
  chain: 'eip155:1',
  value: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
});
const bridgedUsdc = createTokenIdentity({
  kind: 'address',
  chain: 'eip155:8453',
  value: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
});
const native = { kind: 'native', chain: createChainId('eip155:1') } as const;
const listings = new Map<string, Listing>([
  [assetKey(usdc), { tier: 'trusted', reason: 'reviewed', issuance: 'canonical' }],
]);

describe('trust tier', () => {
  it('T9: comes from the registry only; a lookalike of a trusted symbol is unknown', () => {
    expect(trustOf(usdc, listings).trustTier).toBe('trusted');
    expect(trustOf(lookalike, listings)).toEqual({ trustTier: 'unknown', tierReason: 'first_seen', issuance: null });
  });

  it('writes a first-sight row once per unknown token and none for a known one', () => {
    const rows = firstSightRows([usdc, lookalike, lookalike, weth], new Set([assetKey(weth)]), listings);
    expect(rows.map((row) => row.token)).toEqual([usdc, lookalike]);
  });
});

describe('holdings', () => {
  const amount = (atoms: bigint) => createAmount(atoms, 18);

  it('T11: a native coin and its wrapped twin are two lines, never summed', () => {
    const totals = sumHoldings([
      { asset: native, amount: amount(5n) },
      { asset: weth, amount: amount(7n) },
    ]);
    expect([...totals.values()].map((total) => total.atoms)).toEqual([5n, 7n]);
  });

  it('T12: the same token on two chains stays separate; the same asset adds', () => {
    const totals = sumHoldings([
      { asset: usdc, amount: amount(1n) },
      { asset: bridgedUsdc, amount: amount(2n) },
      { asset: usdc, amount: amount(3n) },
    ]);
    expect(totals.get(assetKey(usdc))?.atoms).toBe(4n);
    expect(totals.get(assetKey(bridgedUsdc))?.atoms).toBe(2n);
  });
});

describe('Solana accounts', () => {
  it('are case-sensitive: mints that differ only by case are distinct assets', () => {
    const a = createTokenIdentity({
      kind: 'mint',
      chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      value: 'So11111111111111111111111111111111111111112',
    });
    const b = createTokenIdentity({
      kind: 'mint',
      chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      value: 'So11111111111111111111111111111111111111111',
    });
    expect(assetKey(a)).not.toBe(assetKey(b));
    expect(assetKey({ ...a, value: a.value.toLowerCase() })).not.toBe(assetKey(a));
  });
});
