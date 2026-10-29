import { type Measured, operationRequestSchema, poolDetailSchema, positionListSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config.ts';
import { createMockRuntime } from '../../../../mocks/runtime.ts';
import { addQuery, addRequest } from './add.ts';
import { poolPath } from './listed.ts';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const { positions } = positionListSchema.parse(runtime.request('/v1/me/positions').body);
const position = positions.find((item) => item.rangeLow !== null && item.liquidity.grid === 'ticks');
if (!position) throw new Error('the mock has no ranged tick position');
const detail = poolDetailSchema.parse(runtime.request(poolPath(position.pool.identity)).body);
const settings = { ...DEFAULT_PREFERENCES, zapAutoBalance: true, priority: 'priority' as const };
const exact = (value: string): Measured<string> => ({ status: 'exact', value, observedAt: BUILD_EPOCH });
const nonExact: Measured<string>[] = [
  { status: 'stale', value: '1', observedAt: BUILD_EPOCH },
  { status: 'provisional', value: '1', observedAt: BUILD_EPOCH, source: 'single-feed' },
  {
    status: 'disputed',
    values: [
      { value: '1', source: 'a' },
      { value: '2', source: 'b' },
    ],
    observedAt: BUILD_EPOCH,
  },
  { status: 'unavailable', reason: 'No feed' },
];

describe('adding to a position', () => {
  it('asks the pool for a quote of the dollars typed, at the position range, and sends what was quoted', () => {
    const made = addQuery(position, detail, '100', settings);
    if (!('query' in made)) throw new Error(made.problem);
    expect(made.query).toMatchObject({ range: 'custom', balance: 'on', amountBase: '0', speed: 'fast' });
    expect(BigInt(made.query.amountQuote ?? '0')).toBeGreaterThan(0n);
    const answer = runtime.request(`${poolPath(position.pool.identity)}/zap-quote?${new URLSearchParams(made.query)}`);
    expect(answer.status).toBe(200);
    const request = operationRequestSchema.parse(addRequest(position, made.query));
    expect(request).toMatchObject({
      kind: 'add',
      positionId: position.id,
      amountQuote: made.query.amountQuote,
      balance: true,
    });
  });

  it('splits the dollars by the range share when auto-balance is off', () => {
    const made = addQuery(position, detail, '100', { ...settings, zapAutoBalance: false });
    if (!('query' in made)) throw new Error(made.problem);
    expect(made.query.balance).toBe('off');
  });

  it.each([
    ['9007199254740993.123456789012345678', '1', 18, '9007199254740993123456789012345678'],
    ['1.123456789123', '1', 6, '1123456'],
    ['0.000000000000000001', '1', 18, '1'],
    ['1.000000000000000001', '1.000000000000000001', 18, '1000000000000000000'],
    ['1', '3', 6, '333333'],
  ])('quotes $%s at price %s with %i decimals as %s base units', (dollars, price, decimals, units) => {
    const priced = { ...detail, quotePriceUsd: exact(price) };
    const tokens = { ...position.pool, quote: { ...position.pool.quote, decimals } };
    const made = addQuery({ ...position, pool: tokens }, priced, dollars, settings);
    if (!('query' in made)) throw new Error(made.problem);
    expect(made.query.amountQuote).toBe(units);
    expect(addRequest(position, made.query)?.kind).toBe('add');
  });

  it('keeps the dollar precision when splitting a full position without auto-balance', () => {
    const full = {
      ...position,
      pool: {
        ...position.pool,
        base: { ...position.pool.base, decimals: 3 },
        quote: { ...position.pool.quote, decimals: 3 },
      },
      rangeLow: null,
      rangeHigh: null,
    };
    const priced = { ...detail, pool: { ...detail.pool, priceUsd: exact('2') }, quotePriceUsd: exact('1') };
    const made = addQuery(full, priced, '9007199254740993.01', { ...settings, zapAutoBalance: false });
    if (!('query' in made)) throw new Error(made.problem);
    expect(made.query).toMatchObject({
      range: 'full',
      amountBase: '2251799813685248252',
      amountQuote: '4503599627370496505',
    });
  });

  it('keeps the dollar precision when splitting a bounded position without auto-balance', () => {
    const ranged = {
      ...position,
      pool: {
        ...position.pool,
        base: { ...position.pool.base, decimals: 3 },
        quote: { ...position.pool.quote, decimals: 3 },
      },
      rangeLow: exact('0.25'),
      rangeHigh: exact('4'),
    };
    const priced = { ...detail, pool: { ...detail.pool, priceUsd: exact('1') }, quotePriceUsd: exact('2') };
    const made = addQuery(ranged, priced, '9007199254740993.01', { ...settings, zapAutoBalance: false });
    if (!('query' in made)) throw new Error(made.problem);
    expect(made.query).toMatchObject({
      range: 'custom',
      low: '0.125',
      high: '2',
      amountBase: '4503599627370496505',
      amountQuote: '2251799813685248252',
    });
  });

  it.each([
    ['0', '4', '2', '0', '2'],
    [
      '9007199254740993.123456789',
      '9007199254740994.123456789',
      '1',
      '9007199254740993.123456789',
      '9007199254740994.123456789',
    ],
    [
      '0.000000000000000000000001',
      '0.000000000000000000000004',
      '2',
      '0.0000000000000000000000005',
      '0.000000000000000000000002',
    ],
    ['1.000000000000000001', '2.000000000000000002', '1.000000000000000001', '1', '2'],
    ['1', '2', '3', `0.${'3'.repeat(36)}`, `0.${'6'.repeat(36)}`],
  ])('quotes the USD range %s–%s at price %s as %s–%s', (low, high, price, expectedLow, expectedHigh) => {
    const ranged = { ...position, rangeLow: exact(low), rangeHigh: exact(high) };
    const priced = { ...detail, quotePriceUsd: exact(price) };
    const made = addQuery(ranged, priced, '100', settings);
    if (!('query' in made)) throw new Error(made.problem);
    expect(made.query).toMatchObject({ range: 'custom', low: expectedLow, high: expectedHigh });
    expect(addRequest(ranged, made.query)?.kind).toBe('add');
  });

  it.each(nonExact)('rejects bounded adds with a $status range or price', (measurement) => {
    for (const edge of ['rangeLow', 'rangeHigh'] as const) {
      expect(addQuery({ ...position, [edge]: measurement }, detail, '100', settings)).toEqual({
        problem: 'The range of the position is not known',
      });
    }
    for (const priced of [
      { ...detail, quotePriceUsd: measurement },
      { ...detail, pool: { ...detail.pool, priceUsd: measurement } },
    ]) {
      expect(addQuery(position, priced, '100', settings)).toEqual({
        problem: 'The prices of the pool are not exact now',
      });
    }
  });

  it('preserves the full-position path when bounds are absent or the pool has no grid', () => {
    const unknown = { status: 'unavailable', reason: 'No range' } as const;
    for (const full of [
      { ...position, rangeLow: null, rangeHigh: unknown },
      { ...position, rangeLow: unknown, rangeHigh: null },
      {
        ...position,
        rangeLow: unknown,
        rangeHigh: unknown,
        liquidity: { ...position.liquidity, grid: 'none' as const },
      },
    ]) {
      const made = addQuery(full, detail, '100', settings);
      if (!('query' in made)) throw new Error(made.problem);
      expect(made.query.range).toBe('full');
      expect(made.query).not.toHaveProperty('low');
      expect(made.query).not.toHaveProperty('high');
    }
  });

  it('rejects custom bin strategies when the position has no exact per-bin weights', () => {
    const bins = {
      ...position,
      liquidity: { ...position.liquidity, grid: 'bins' as const, strategy: 'custom' as const },
    };
    expect(addQuery(bins, detail, '100', settings)).toEqual({
      problem: 'The bin weights of the position are not known',
    });
    const preset = addQuery({ ...bins, liquidity: { ...bins.liquidity, strategy: 'curve' } }, detail, '100', settings);
    if (!('query' in preset)) throw new Error(preset.problem);
    expect(preset.query.strategy).toBe('curve');
    expect(preset.query).not.toHaveProperty('weights');
  });

  it.each(['0', '-1', 'NaN', 'Infinity', '1e3', '0x10', '1'.repeat(1025)])(
    'rejects an invalid amount: %.20s',
    (amount) => {
      expect(addQuery(position, detail, amount, settings)).toEqual({ problem: 'Type an amount in dollars' });
    },
  );

  it('asks nothing without an amount or exact prices, and says why', () => {
    expect(addQuery(position, detail, '', settings)).toEqual({ problem: 'Type an amount in dollars' });
    const unpriced = { ...detail, quotePriceUsd: { status: 'unavailable', reason: 'not read' } as const };
    expect(addQuery(position, unpriced, '100', settings)).toEqual({
      problem: 'The prices of the pool are not exact now',
    });
  });
});
