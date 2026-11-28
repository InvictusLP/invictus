import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { jupiterPrice, jupiterToken } from './jupiter.ts';

const MINT = 'DHxM6TfgiWJXLZd5B4UMXoCWQ7nRGfP8teFd3b4wpump';

describe('jupiterToken', () => {
  it('reads the creation time and the launchpad of the token whose id is the mint', async () => {
    const deps = fakeDeps({ body: fixture('jupiter-tokens-v2-search-solana') });
    const { reading, cost } = await jupiterToken(deps, MINT);
    expect(deps.urls).toEqual([`https://lite-api.jup.ag/tokens/v2/search?query=${MINT}`]);
    expect(cost).toBe(1);
    expect(reading).toEqual({
      value: { createdAt: Date.UTC(2026, 9, 16, 22, 41, 7) / 1000, launchpad: 'pump.fun' },
      source: 'jupiter',
      observedAt: 1_793_000_000,
    });
  });

  it("reads a null launchpad as absent and never reports a pool creation as the token's", async () => {
    const body = JSON.stringify([
      { id: MINT, launchpad: null, createdAt: '2026-10-16T22:41:07Z' },
      { id: 'other', createdAt: null, firstPool: { createdAt: '2026-10-16T22:41:07Z' } },
    ]);
    expect((await jupiterToken(fakeDeps({ body }), MINT)).reading).toMatchObject({
      value: { createdAt: Date.UTC(2026, 9, 16, 22, 41, 7) / 1000 },
    });
    expect((await jupiterToken(fakeDeps({ body }), 'other')).reading).toEqual({
      unavailable: 'provider has no figure for the token',
    });
  });

  it('accepts a creation time written with an offset', async () => {
    const body = JSON.stringify([{ id: MINT, createdAt: '2026-10-17T05:41:07+07:00' }]);
    expect((await jupiterToken(fakeDeps({ body }), MINT)).reading).toMatchObject({
      value: { createdAt: Date.UTC(2026, 9, 16, 22, 41, 7) / 1000 },
    });
  });

  it('never takes a lookalike for the token', async () => {
    const { reading } = await jupiterToken(fakeDeps({ body: fixture('jupiter-tokens-v2-search-solana') }), 'other');
    expect(reading).toEqual({ unavailable: 'token not known to the provider' });
  });

  it('is unavailable with no figure, and for a failure or a wrong shape', async () => {
    const bare = JSON.stringify([{ id: MINT }]);
    expect((await jupiterToken(fakeDeps({ body: bare }), MINT)).reading).toEqual({
      unavailable: 'provider has no figure for the token',
    });
    expect((await jupiterToken(fakeDeps({ status: 429 }), MINT)).reading).toEqual({ unavailable: 'rate limited' });
    expect((await jupiterToken(fakeDeps({ body: '{}' }), MINT)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
  });
});

describe('jupiterPrice', () => {
  const WSOL = 'So11111111111111111111111111111111111111112';

  it('reads the price as the text the provider wrote', async () => {
    const deps = fakeDeps({ body: fixture('jupiter-price-v3-solana') });
    expect(await jupiterPrice(deps, WSOL)).toEqual({
      reading: { value: { priceUsd: '81.41685384674179' }, source: 'jupiter', observedAt: 1_793_000_000 },
      cost: 1,
    });
    expect(deps.urls).toEqual([`https://lite-api.jup.ag/price/v3?ids=${WSOL}`]);
  });

  it('writes an exponent out as exact plain decimal text', async () => {
    const price = async (usdPrice: string) =>
      (await jupiterPrice(fakeDeps({ body: `{"${WSOL}":{"usdPrice":${usdPrice}}}` }), WSOL)).reading;
    expect(await price('1.2e-7')).toMatchObject({ value: { priceUsd: '0.00000012' } });
    expect(await price('3.5e2')).toMatchObject({ value: { priceUsd: '350' } });
    expect(await price('1.5e1')).toMatchObject({ value: { priceUsd: '15' } });
    expect(await price('12.345e1')).toMatchObject({ value: { priceUsd: '123.45' } });
  });

  it('is unavailable for a mint the answer lacks, a zero price or an unexpected shape', async () => {
    expect((await jupiterPrice(fakeDeps({ body: '{}' }), WSOL)).reading).toEqual({
      unavailable: 'provider has no price for the token',
    });
    expect((await jupiterPrice(fakeDeps({ body: `{"${WSOL}":{"usdPrice":0}}` }), WSOL)).reading).toEqual({
      unavailable: 'provider has no price for the token',
    });
    expect((await jupiterPrice(fakeDeps({ body: `{"${WSOL}":{"usdPrice":"abc"}}` }), WSOL)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
    expect((await jupiterPrice(fakeDeps({ status: 429 }), WSOL)).reading).toEqual({ unavailable: 'rate limited' });
  });
});
