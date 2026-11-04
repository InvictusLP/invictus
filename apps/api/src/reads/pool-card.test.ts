import { poolSummarySchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { type CardRow, percentChange, poolSummary } from './pool-card.ts';

const fresh = { now: 1000, staleAfter: 120 };

const row: CardRow = {
  pool_id: '1',
  caip2: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  deployment: 'base',
  pool_model: 'contract',
  pool_ref: Buffer.from('11'.repeat(20), 'hex'),
  fee_ppb: '500000',
  spacing: 60,
  family: 'tick',
  has_hook: false,
  hook: null,
  launchpad_slug: null,
  launchpad_name: null,
  tags: [],
  pool_created_at: '900',
  token_created_at: '800',
  price_usd: '1.5',
  market_cap_usd: '1000',
  fdv_usd: '2000',
  circulating_pct: '50',
  tvl_usd: '300',
  gaps: {},
  sources: { exclusions: 'v1' },
  as_of: '990',
  base_address: Buffer.from('22'.repeat(20), 'hex'),
  base_symbol: 'AAA',
  base_name: 'Token A',
  base_logo: null,
  base_decimals: 18,
  quote_address: null,
  quote_symbol: 'ETH',
  quote_name: 'Ether',
  quote_logo: 'a'.repeat(64),
  quote_decimals: 18,
  price_change_pct: '2.5',
  volume_usd: '150',
  volume_prev_usd: '100',
  fees_usd: '0',
  fees_prev_usd: '0',
  window_tvl_usd: '300',
  tvl_prev_usd: '400',
  fee_apr: '12',
  fee_apr_prev: '10',
  trend: ['1', '1.5'],
  window_as_of: '990',
};

describe('percentChange', () => {
  it('is exact, to four places toward zero', () => {
    expect(percentChange('150', '100')).toBe('50.0000');
    expect(percentChange('300', '400')).toBe('-25.0000');
    expect(percentChange('2', '3')).toBe('-33.3333');
  });

  it('states nothing without a base, and keeps a measured zero', () => {
    expect(percentChange('1', '0')).toBeNull();
    expect(percentChange(null, '1')).toBeNull();
    expect(percentChange('0', '5')).toBe('-100.0000');
  });
});

describe('poolSummary', () => {
  it('builds a row the contract accepts', () => {
    const summary = poolSummary(row, fresh);
    expect(poolSummarySchema.safeParse(summary).success).toBe(true);
    expect(summary).toMatchObject({
      feePercent: { status: 'exact', value: '0.0500000' },
      tvlChangePercent: { value: '-25.0000' },
      volumeChangePercent: { value: '50.0000' },
      // Fees were 0 and are 0: a measured zero is data, but it has no base to change against.
      feesUsd: { status: 'exact', value: '0' },
      feesChangePercent: { status: 'unavailable' },
      spacing: { kind: 'tick-spacing', value: 60 },
    });
    expect(summary?.quote.logo).toBe('a'.repeat(64));
  });

  it('marks a figure stale past the bound', () => {
    expect(poolSummary({ ...row, as_of: '800' }, fresh)?.priceUsd.status).toBe('stale');
  });

  it('keeps supply figures unavailable until the exclusions were reviewed', () => {
    const summary = poolSummary({ ...row, sources: {} }, fresh);
    expect(summary?.marketCapUsd).toMatchObject({ status: 'unavailable' });
    expect(summary?.circulatingPercent).toMatchObject({ status: 'unavailable' });
    expect(summary?.sources.supply).toEqual({ method: 'erc20-total-supply', exclusions: null });
    expect(poolSummarySchema.safeParse(summary).success).toBe(true);
  });

  it('gives the stored reason for a missing figure, never zero', () => {
    const summary = poolSummary({ ...row, tvl_usd: null, gaps: { tvl_usd: 'no pool state' } }, fresh);
    expect(summary?.tvlUsd).toEqual({ status: 'unavailable', reason: 'no pool state' });
  });

  it('answers a pool with no window row unavailable for every window figure', () => {
    const summary = poolSummary(
      {
        ...row,
        price_change_pct: null,
        volume_usd: null,
        fees_usd: null,
        fee_apr: null,
        trend: null,
        window_as_of: null,
      },
      fresh,
    );
    expect(summary?.volumeUsd.status).toBe('unavailable');
    expect(summary?.trend.status).toBe('unavailable');
    expect(poolSummarySchema.safeParse(summary).success).toBe(true);
  });

  it('leaves out a pool whose token has no symbol', () => {
    expect(poolSummary({ ...row, base_symbol: null }, fresh)).toBeUndefined();
  });

  it('refuses a logo that is not a content id', () => {
    expect(poolSummary({ ...row, base_logo: 'https://evil.test/x.png' }, fresh)?.base.logo).toBeNull();
  });
});
