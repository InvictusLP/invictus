import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { geckoterminalLockedLiquidity, geckoterminalTokenSecurity } from './geckoterminal.ts';

describe('geckoterminalTokenSecurity', () => {
  it('reads the verdict, holder count and top ten share', async () => {
    const deps = fakeDeps({ body: fixture('geckoterminal-token-info-base') });
    const { reading, cost } = await geckoterminalTokenSecurity(
      deps,
      'base',
      '0xd94408f99e5fab44b65fb30862d46a9596396457',
    );
    expect(deps.urls).toEqual([
      'https://api.geckoterminal.com/api/v2/networks/base/tokens/0xd94408f99e5fab44b65fb30862d46a9596396457/info',
    ]);
    expect(cost).toBe(1);
    expect(reading).toEqual({
      value: { checks: [{ check: 'honeypot', risk: 'none' }], holders: 134, topHoldersPercent: '99.1414' },
      source: 'geckoterminal',
      observedAt: 1_793_000_000,
    });
  });

  it('asks the network by its own id', async () => {
    const deps = fakeDeps({ body: '{}' });
    await geckoterminalTokenSecurity(deps, 'ethereum', '0xa');
    expect(deps.urls[0]).toContain('/networks/eth/');
  });

  it('is unavailable when the provider has no verdict and no holder figure, never a pass', async () => {
    for (const name of ['geckoterminal-token-info-hyperevm', 'geckoterminal-token-info-solana']) {
      const { reading } = await geckoterminalTokenSecurity(fakeDeps({ body: fixture(name) }), 'solana', 'x');
      expect(reading).toEqual({ unavailable: 'provider has no figure for the token' });
    }
  });

  it('reports a honeypot as danger', async () => {
    const body = JSON.stringify({ data: { attributes: { is_honeypot: true } } });
    const { reading } = await geckoterminalTokenSecurity(fakeDeps({ body }), 'hyperevm', '0xa');
    expect(reading).toMatchObject({ value: { checks: [{ check: 'honeypot', risk: 'danger' }] } });
  });

  it('refuses an answer of the wrong shape', async () => {
    const body = JSON.stringify({ data: { attributes: { is_honeypot: 'yes' } } });
    const { reading } = await geckoterminalTokenSecurity(fakeDeps({ body }), 'base', '0xa');
    expect(reading).toEqual({ unavailable: 'answer has an unexpected shape' });
  });
});

describe('geckoterminalLockedLiquidity', () => {
  it('is unavailable, not zero, when the pool has no lock figure', async () => {
    const deps = fakeDeps({ body: fixture('geckoterminal-pool-base') });
    const { reading } = await geckoterminalLockedLiquidity(deps, 'base', '0x2df380544b88adb3ad0a94100dcc45fd705aae2d');
    expect(deps.urls[0]).toBe(
      'https://api.geckoterminal.com/api/v2/networks/base/pools/0x2df380544b88adb3ad0a94100dcc45fd705aae2d',
    );
    expect(reading).toEqual({ unavailable: 'provider reports no lock figure for the pool' });
  });

  it('reads a lock figure given as text or as a number, and a measured zero as zero', async () => {
    const answer = (locked: unknown) =>
      JSON.stringify({ data: { attributes: { locked_liquidity_percentage: locked } } });
    const read = async (locked: unknown) =>
      (await geckoterminalLockedLiquidity(fakeDeps({ body: answer(locked) }), 'base', '0xa')).reading;
    expect(await read('87.5')).toMatchObject({ value: { lockedLiquidityPercent: '87.5' } });
    expect(await read(12.25)).toMatchObject({ value: { lockedLiquidityPercent: '12.250000' } });
    expect(await read('0')).toMatchObject({ value: { lockedLiquidityPercent: '0' } });
    expect(await read(101)).toEqual({ unavailable: 'answer has an unexpected shape' });
  });
});
