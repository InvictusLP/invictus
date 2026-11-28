import { describe, expect, it } from 'vitest';
import {
  candlePageSchema,
  POOL_ACTIONS,
  poolAnalyticsSchema,
  poolDetailSchema,
  poolPathSchema,
  poolStatsSchema,
  STATS_WINDOWS,
  tokenSecuritySchema,
} from './pool-detail.ts';
import { poolFacetsQuerySchema, poolListQuerySchema, poolSummarySchema } from './pools.ts';

const exact = (value: string) => ({ status: 'exact', value, observedAt: 1 });
const unavailable = { status: 'unavailable', reason: 'no checked supply review' };
const token = (symbol: string, decimals: number) => ({
  chain: 'base',
  address: `0x${symbol === 'WETH' ? '4' : '8'}${'2'.repeat(39)}`,
  symbol,
  name: symbol,
  logo: null,
  decimals,
});

const row = (exclusions: string | null, marketCap: object) => ({
  identity: {
    chain: 'base',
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
  sources: { supply: { method: 'erc20-total-supply', exclusions }, figures: {} },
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
  it('preserves tax measurements and distinguishes inapplicable taxes from unread ones', () => {
    const security = {
      checks: [],
      buyTaxPercent: { source: 'goplus', value: exact('0') },
      sellTaxPercent: { source: 'honeypot', value: exact('1.5') },
      holders: null,
      topHoldersPercent: { source: 'goplus', value: '12.5' },
      lockedLiquidityPercent: null,
    };
    for (const field of ['buyTaxPercent', 'sellTaxPercent']) {
      for (const figure of [
        { source: 'goplus', value: exact('0') },
        { source: 'simulation', value: { status: 'stale', value: '1.5', observedAt: 1 } },
        { source: 'goplus', value: { status: 'provisional', value: '1.5', observedAt: 1, source: 'goplus' } },
        { source: null, value: { status: 'unavailable', reason: 'not-applicable' } },
        { source: null, value: { status: 'unavailable', reason: 'unread' } },
      ]) {
        const result = { ...security, [field]: figure };
        expect(tokenSecuritySchema.parse(result)).toEqual(result);
      }
      for (const value of [
        null,
        '0',
        exact('0'),
        { source: 'goplus', value: '0' },
        { source: 'nobody', value: exact('0') },
        { source: null, value: exact('0') },
        { source: 'goplus', value: { status: 'exact', value: 'bad', observedAt: 1 } },
      ])
        expect(tokenSecuritySchema.safeParse({ ...security, [field]: value }).success).toBe(false);
    }
  });

  it('takes each check, tax and holder figure from its own source', () => {
    const mixed = {
      checks: [
        { check: 'honeypot', risk: 'none', source: 'honeypot' },
        { check: 'mintable', risk: 'caution', source: 'goplus' },
        { check: 'transfer-pausable', risk: 'none', source: 'simulation' },
      ],
      buyTaxPercent: { source: 'honeypot', value: exact('1') },
      sellTaxPercent: { source: 'simulation', value: exact('2') },
      holders: { source: 'goplus', value: 1200 },
      topHoldersPercent: { source: 'goplus', value: '40.5' },
      lockedLiquidityPercent: null,
    };
    expect(tokenSecuritySchema.parse(mixed)).toEqual(mixed);
    const [first = {}, ...rest] = mixed.checks;
    const { source: _, ...bare } = first as { source?: string };
    expect(tokenSecuritySchema.safeParse({ ...mixed, checks: [bare, ...rest] }).success).toBe(false);
    expect(tokenSecuritySchema.safeParse({ ...mixed, source: 'goplus', holders: { value: 1 } }).success).toBe(false);
  });

  it('refuses a sources entry without observedAt, a source or extra fields', () => {
    const stamp = { source: 'geckoterminal', observedAt: 5 };
    const withFigures = (figures: object) => ({ ...row('v1', exact('1')), sources: { ...row('v1', exact('1')).sources, figures } });
    expect(poolSummarySchema.safeParse(withFigures({ volumeUsd: stamp })).success).toBe(true);
    for (const bad of [{ source: 'geckoterminal' }, { observedAt: 5 }, { ...stamp, extra: 1 }])
      expect(poolSummarySchema.safeParse(withFigures({ volumeUsd: bad })).success).toBe(false);
  });

  it('requires unavailable circulating supply until exclusions are checked', () => {
    const detail = {
      pool: row(null, unavailable),
      poolPrice: exact('3000'),
      quotePriceUsd: exact('1'),
      reserves: { base: exact('100'), quote: exact('100') },
      supply: { total: exact('1000'), circulating: unavailable },
      liquidity: 'active',
      orientation: { reason: 'stable quote' },
      trust: { base: 'trusted', quote: 'trusted' },
      security: unavailable,
      intervals: ['1h'],
      actions: Object.fromEntries(POOL_ACTIONS.map((action) => [action, { enabled: true }])),
      siblings: [],
      sources: {},
      asOf: 1,
    };
    expect(poolDetailSchema.safeParse(detail).success).toBe(true);
    for (const circulating of [
      exact('900'),
      { status: 'stale', value: '900', observedAt: 1 },
      { status: 'provisional', value: '900', observedAt: 1, source: 'chain' },
      {
        status: 'disputed',
        values: [
          { value: '900', source: 'chain' },
          { value: '800', source: 'indexer' },
        ],
        observedAt: 1,
      },
      unavailable,
    ]) {
      const supply = { ...detail.supply, circulating };
      expect(poolDetailSchema.safeParse({ ...detail, supply }).success).toBe(circulating.status === 'unavailable');
      expect(poolDetailSchema.safeParse({ ...detail, pool: row('2026-10-26', exact('1000')), supply }).success).toBe(
        true,
      );
    }
    expect(poolDetailSchema.safeParse({ ...detail, pool: row(null, exact('1000')) }).success).toBe(false);
    expect(poolDetailSchema.safeParse({ ...detail, supply: { ...detail.supply, total: exact('1.5') } }).success).toBe(
      false,
    );
  });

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
    for (const names of [
      ['5m', '5m', '24h'],
      ['1h', '5m', '24h'],
      ['24h', '1h', '5m'],
      ['5m', '1h'],
      ['5m', '1h', '24h', '24h'],
      ['5m', '6h', '24h'],
    ])
      expect(poolStatsSchema.safeParse({ ...stats, windows: names.map(window) }).success).toBe(false);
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
    expect(candlePageSchema.safeParse({ ...page, usdCoverage: null }).success).toBe(false);
    expect(candlePageSchema.safeParse({ ...page, interval: '1w' }).success).toBe(false);
    const traded = {
      time: 0,
      kind: 'traded',
      coverage: 'complete',
      basis: 'swap',
      open: '1',
      high: '2',
      low: '1',
      close: '2',
      volumeUsd: exact('1'),
    };
    expect(candlePageSchema.safeParse({ ...page, items: [traded] }).success).toBe(false);
    expect(candlePageSchema.safeParse({ ...page, items: [...page.items, traded] }).success).toBe(false);
    for (const usdCoverage of ['complete', 'partial']) {
      expect(candlePageSchema.safeParse({ ...page, usdCoverage, items: [traded] }).success).toBe(true);
      expect(candlePageSchema.safeParse({ ...page, unit: 'quote', usdCoverage }).success).toBe(false);
    }
    expect(candlePageSchema.safeParse({ ...page, unit: 'quote' }).success).toBe(false);
    expect(candlePageSchema.safeParse({ ...page, unit: 'quote', usdCoverage: null, items: [traded] }).success).toBe(
      true,
    );
    expect(candlePageSchema.safeParse({ ...page, items: [] }).success).toBe(true);
    expect(
      candlePageSchema.safeParse({ ...page, items: [{ time: 0, kind: 'no_trades', coverage: 'complete' }] }).success,
    ).toBe(true);
  });

  it('preserves measurement status and unavailable reasons for daily USD figures', () => {
    const analytics = { windowDays: 1, feeAprPercent: exact('1'), volumeToTvl: exact('1'), asOf: 1 };
    for (const value of [
      exact('0'),
      { status: 'stale', value: '1', observedAt: 1 },
      { status: 'provisional', value: '1', observedAt: 1, source: 'chain' },
      {
        status: 'disputed',
        values: [
          { value: '1', source: 'chain' },
          { value: '2', source: 'indexer' },
        ],
        observedAt: 1,
      },
      { status: 'unavailable', reason: 'no USD price' },
    ]) {
      const series = [{ day: 0, value }];
      const result = { ...analytics, feesUsd: series, volumeUsd: series };
      expect(poolAnalyticsSchema.parse(result)).toEqual(result);
    }
    for (const field of ['feesUsd', 'volumeUsd']) {
      const result = { ...analytics, feesUsd: [], volumeUsd: [] };
      for (const value of [null, '1', 1, { status: 'unavailable' }, { status: 'exact', value: '1' }])
        expect(poolAnalyticsSchema.safeParse({ ...result, [field]: [{ day: 0, value }] }).success).toBe(false);
      const series = Array(90).fill({ day: 0, value: unavailable });
      expect(poolAnalyticsSchema.safeParse({ ...result, [field]: series }).success).toBe(true);
      expect(poolAnalyticsSchema.safeParse({ ...result, [field]: [...series, series[0]] }).success).toBe(false);
    }
  });
});

describe('poolPathSchema', () => {
  const rest = ['uniswap', 'v3', 'main', '0x4c36388be6f416a29c8d8eee81c771ce6be14b18'];

  it('names the chain by its slug and hands the identity on under it', () => {
    const parsed = poolPathSchema.parse(['robinhood', ...rest]);
    expect(parsed.chain).toBe('robinhood');
    expect(parsed.poolKey).toEqual({ kind: 'address', value: rest[3] });
  });

  it('takes a Solana account on solana only', () => {
    const account = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
    expect(poolPathSchema.parse(['solana', 'raydium', 'clmm', 'main', account]).poolKey.kind).toBe('account');
    expect(poolPathSchema.safeParse(['base', 'raydium', 'clmm', 'main', account]).success).toBe(false);
  });

  it.each(['eip155:4663', 'ROBINHOOD', 'unknown', ''])('refuses the chain %j', (chain) => {
    expect(poolPathSchema.safeParse([chain, ...rest]).success).toBe(false);
  });
});
