import { type Measured, positionListSchema } from '@invictus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILD_EPOCH, MOCK_SEED } from './config.ts';
import { NO_TRAITS, poolDepth, quoteUsd } from './data/pool-market.ts';
import { poolStats } from './data/pool-stats.ts';
import { generatePools } from './data/pools.ts';
import { dayNumber, type LedgerPosition } from './data/portfolio.ts';
import { positionList } from './handlers/positions.ts';

vi.mock('./data/pool-market.ts', async (original) => {
  const actual = await original<typeof import('./data/pool-market.ts')>();
  return { ...actual, poolDepth: vi.fn(actual.poolDepth) };
});

const pool = generatePools(MOCK_SEED, BUILD_EPOCH).find((pool) => pool.spacing?.kind === 'tick-spacing');
if (!pool) throw new Error('The mock market has no tick pool');
const position: LedgerPosition = {
  id: 'pos-001',
  pool,
  capital: 100_000n,
  opened: dayNumber(BUILD_EPOCH) - 1,
  closed: null,
  days: [],
  gasOpen: 1n,
  gasClose: 0n,
  partial: false,
  pricePosition: 50,
  unclaimed: 0n,
};
const center = pool.basePrice / Number(quoteUsd(pool));
const exact = (value: string) => ({ status: 'exact', value, observedAt: BUILD_EPOCH }) as const;
const bin = (low: number, high: number, valueUsd: Measured<string>) => ({
  low: String(low * center),
  high: String(high * center),
  base: '0',
  quote: '0',
  valueUsd,
});
const depth: ReturnType<typeof poolDepth> = {
  grid: 'ticks',
  price: String(center),
  bins: [bin(0.9, 0.99, exact('1')), bin(0.99, 1.01, exact('2')), bin(1.01, 1.1, exact('3'))],
  active: 1,
  asOf: BUILD_EPOCH,
};
const nonExact: Measured<string>[] = [
  { status: 'stale', value: '2', observedAt: BUILD_EPOCH },
  { status: 'provisional', value: '2', observedAt: BUILD_EPOCH, source: 'single-feed' },
  { status: 'unavailable', reason: 'Not read' },
  {
    status: 'disputed',
    values: [
      { value: '2', source: 'a' },
      { value: '3', source: 'b' },
    ],
    observedAt: BUILD_EPOCH,
  },
];
const bars = () => {
  const answer = positionList([position], 'healthy', BUILD_EPOCH);
  expect(answer.status).toBe(200);
  const result = positionListSchema.parse(answer.body).positions[0];
  if (!result) throw new Error('The position was not returned');
  return result.liquidity.bars;
};

afterEach(() => vi.mocked(poolDepth).mockReset());

describe('liquidity totals', () => {
  it('sums exact bins and keeps a measured zero exact', () => {
    vi.mocked(poolDepth).mockReturnValue(depth);
    expect(poolStats(pool, BUILD_EPOCH, NO_TRAITS).activeTvlUsd).toEqual(exact('6'));
    expect(bars().every((bar) => bar.poolUsd.status === 'exact')).toBe(true);
    vi.mocked(poolDepth).mockReturnValue({ ...depth, bins: [bin(0.9, 1.1, exact('0'))] });
    expect(poolStats(pool, BUILD_EPOCH, NO_TRAITS).activeTvlUsd).toEqual(exact('0'));
    expect(bars().every((bar) => bar.poolUsd.status === 'exact' && bar.poolUsd.value === '0.00')).toBe(true);
  });

  it.each(nonExact)('makes only overlapping totals unavailable for a $status bin', (value) => {
    vi.mocked(poolDepth).mockReturnValue({ ...depth, bins: [...depth.bins, bin(0.99, 1.01, value)] });
    expect(poolStats(pool, BUILD_EPOCH, NO_TRAITS).activeTvlUsd.status).toBe('unavailable');
    const result = bars();
    const overlapping = result.filter(
      (bar) => Number(bar.low) < pool.basePrice * 1.01 && Number(bar.high) > pool.basePrice * 0.99,
    );
    const outside = result.filter((bar) => !overlapping.includes(bar));
    expect(overlapping.length).toBeGreaterThan(0);
    expect(outside.length).toBeGreaterThan(0);
    expect(overlapping.every((bar) => bar.poolUsd.status === 'unavailable')).toBe(true);
    expect(outside.every((bar) => bar.poolUsd.status === 'exact')).toBe(true);
  });

  it('ignores non-exact bins outside the measured ranges', () => {
    vi.mocked(poolDepth).mockReturnValue({
      ...depth,
      bins: [...depth.bins, bin(2, 3, { status: 'unavailable', reason: 'Not read' })],
    });
    expect(poolStats(pool, BUILD_EPOCH, NO_TRAITS).activeTvlUsd).toEqual(exact('6'));
    expect(bars().every((bar) => bar.poolUsd.status === 'exact')).toBe(true);
  });
});
