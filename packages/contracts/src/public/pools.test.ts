import { describe, expect, it } from 'vitest';
import { candlePageSchema, poolStatsSchema, STATS_WINDOWS } from './pool-detail.ts';
import { poolFacetsQuerySchema, poolListQuerySchema, poolSummarySchema } from './pools.ts';

const exact = (value: string) => ({ status: 'exact', value, observedAt: 1 });
const unavailable = { status: 'unavailable', reason: 'no checked supply review' };
const token = (symbol: string, decimals: number) => ({
  chain: 'eip155:8453',
  address: `0x${symbol === 'WETH' ? '4' : '8'}${'2'.repeat(39)}`,
  symbol,
  name: symbol,
  logoUrl: null,
  decimals,
});

const row = (exclusions: string | null, marketCap: object) => ({
  identity: {
    chain: 'eip155:8453',
    protocol: 'uniswap',
    variant: 'v3',
    deployment: 'base',
    poolKey: { kind: 'address', value: `0x${'1'.repeat(40)}` },
  },
  base: token('WETH', 18),
  quote: token('USDC', 6),
  feePercent: exact('0.05'),
  spacing: { kind: 'tick-spacing', value: 10 },
  launchpad: null,
  hook: null,
  tags: [],
  createdAt: { status: 'exact', value: 1, observedAt: 1 },
  tokenCreatedAt: { status: 'exact', value: 1, observedAt: 1 },
  priceUsd: exact('3000'),
  priceChangePercent: exact('1.5'),
  marketCapUsd: marketCap,
  marketCapChangePercent: marketCap,
  fdvUsd: exact('9000000'),
  circulatingPercent: marketCap,
  tvlUsd: exact('100'),
  tvlChangePercent: exact('0'),
  volumeUsd: exact('10'),
  volumeChangePercent: exact('0'),
  feesUsd: exact('0.01'),
  feesChangePercent: exact('0'),
  feeAprPercent: exact('3.65'),
  feeAprChangePercent: exact('0'),
  trend: { status: 'exact', value: ['1', '2'], observedAt: 1 },
  sources: { supply: { method: 'erc20-total-supply', exclusions } },
});

describe('pool row', () => {
  it('serves circulating figures only after the supply exclusions were checked', () => {
    expect(poolSummarySchema.safeParse(row('2026-10-26', exact('1000'))).success).toBe(true);
    expect(poolSummarySchema.safeParse(row(null, unavailable)).success).toBe(true);
    expect(poolSummarySchema.safeParse(row(null, exact('1000'))).success).toBe(false);
  });

  it('needs the decimals of both tokens', () => {
    const { decimals: _, ...base } = token('WETH', 18);
    expect(poolSummarySchema.safeParse({ ...row(null, unavailable), base }).success).toBe(false);
  });
});

describe('Discover queries', () => {
  it('offers the `all` tab only', () => {
    expect(poolListQuerySchema.parse({}).tab).toBe('all');
    expect(poolListQuerySchema.safeParse({ tab: 'trending' }).success).toBe(false);
  });

  it('answers facets for a chain and a tab, without the list filters', () => {
    expect(Object.keys(poolFacetsQuerySchema.shape).sort()).toEqual(['chain', 'tab']);
  });
});

describe('pool detail figures', () => {
  it('has no 6h window and gives traders as a range', () => {
    expect(STATS_WINDOWS).not.toContain('6h');
    const window = (name: string) => ({
      window: name,
      priceChangePercent: exact('0'),
      swaps: { status: 'exact', value: { total: 1, buys: 1 }, observedAt: 1 },
      volumeUsd: exact('1'),
      netFlowUsd: exact('1'),
    });
    const stats = {
      windows: STATS_WINDOWS.map(window),
      volatilityPercent: exact('1'),
      activeTvlUsd: exact('1'),
      traders24h: { status: 'exact', value: { low: 10, high: 12 }, observedAt: 1 },
      asOf: 1,
    };
    expect(poolStatsSchema.safeParse(stats).success).toBe(true);
    expect(poolStatsSchema.safeParse({ ...stats, traders24h: exact('11') }).success).toBe(false);
    const inverted = { status: 'exact', value: { low: 12, high: 10 }, observedAt: 1 };
    expect(poolStatsSchema.safeParse({ ...stats, traders24h: inverted }).success).toBe(false);
  });

  it('says when a USD candle has no USD price instead of inventing one', () => {
    const page = {
      interval: '1h',
      subject: { base: 'WETH', quote: 'USD' },
      unit: 'usd',
      usdCoverage: 'none',
      items: [{ time: 0, kind: 'missing', coverage: 'missing', reason: 'no-usd-price' }],
      older: null,
      asOf: 1,
    };
    expect(candlePageSchema.safeParse(page).success).toBe(true);
    expect(candlePageSchema.safeParse({ ...page, interval: '1w' }).success).toBe(false);
  });
});
