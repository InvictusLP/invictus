import { compareRatios, createRatio, formatRatio, parseRatio } from '@invictus/core';
import { positionListSchema } from '@invictus/schemas';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { baseShareAt, claimSpec, closeSpec, rangeAround, rebalanceSpec, sendsAtOnce, stillListed } from './actions';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const { positions } = positionListSchema.parse(runtime.request('/v1/me/positions').body);
const position = positions.find((position) => position.rangeLow !== null);
if (!position) throw new Error('The mock has no ranged position');
const exact = (value: string) => ({ status: 'exact', value, observedAt: BUILD_EPOCH }) as const;
const missing = { status: 'unavailable', reason: 'Not read yet.' } as const;
const ready = { ...position, price: exact('2'), valueUsd: exact('100') };
const settings = { ...DEFAULT_PREFERENCES, maxGasUsd: 'off' } as const;
const done = () => {};

it('offers an action only while every position it acts on is listed', () => {
  const [one, two] = [position, { ...position, id: 'another' }];
  for (const make of [claimSpec, closeSpec, rebalanceSpec]) {
    const spec = make([one, two], settings, done);
    expect(stillListed(spec, [two, one])).toBe(true);
    expect(stillListed(spec, [one])).toBe(false);
    expect(stillListed(spec, [])).toBe(false);
  }
  expect(stillListed({}, [])).toBe(true);
});

describe('rebalance confirmation', () => {
  it.each([missing, { status: 'stale', value: '100', observedAt: BUILD_EPOCH } as const, exact('0'), exact('-1')])(
    'blocks a $status valuation without changing the preview',
    (valueUsd) => {
      const unvalued = { ...ready, valueUsd };
      for (const batch of [[unvalued], [ready, unvalued]]) {
        const spec = rebalanceSpec(batch, settings, done);
        for (const values of [{}, { width: 'settings' }, { width: '5' }, { width: '15' }, { width: '30' }]) {
          expect(spec.blocked?.(values)).toContain('not valued');
          expect(spec.rows(values)).toContainEqual({
            label: batch.length === 1 ? 'Swap' : 'Swaps',
            value: 'Not valued',
          });
        }
        expect(sendsAtOnce(spec, false)).toBe(false);
      }
    },
  );

  it('preserves the unknown-price guard and preview', () => {
    const spec = rebalanceSpec([{ ...ready, price: missing }], settings, done);
    expect(spec.blocked?.({})).toBe('The price of a position is not known, so its new range cannot be set.');
    expect(spec.rows({})).toContainEqual({ label: 'Price', value: 'Not known' });
  });

  it('allows known estimates for one or several positions', () => {
    for (const batch of [[ready], [ready, { ...ready, id: `${ready.id}-other` }]]) {
      const spec = rebalanceSpec(batch, settings, done);
      expect(spec.blocked?.({})).toBeNull();
      expect(sendsAtOnce(spec, false)).toBe(true);
      expect(spec.rows({}).some((row) => row.value === 'Not valued')).toBe(false);
    }
  });
});

describe('exact rebalance previews', () => {
  it('keeps price and percentage digits beyond floating point precision', () => {
    expect(
      rangeAround('9007199254740993', 'settings', {
        ...settings,
        zapRangeLow: '-0.000000000000000001',
        zapRangeHigh: '0.000000000000000001',
      }),
    ).toEqual({ low: '9007199254740992.99990992800745259007', high: '9007199254740993.00009007199254740993' });
  });

  it('calculates perfect square shares exactly and preserves range boundaries', () => {
    expect(baseShareAt('4', '1', '9')).toEqual(createRatio(2n, 5n));
    expect(baseShareAt('1', '1', '9')).toEqual(parseRatio('1'));
    expect(baseShareAt('9', '1', '9')).toEqual(parseRatio('0'));
    const tiny = `0.${'0'.repeat(399)}`;
    expect(baseShareAt(`${tiny}4`, `${tiny}1`, `${tiny}9`)).toEqual(createRatio(2n, 5n));
  });

  it('bounds square-root rounding and refuses a range erased by its precision policy', () => {
    const share = baseShareAt('1', '0.5', '2');
    expect(share).not.toBeNull();
    if (!share) throw new Error('missing share');
    expect(formatRatio(share, 30, 'toward-zero')).toBe(`0.4${'9'.repeat(29)}`);
    expect(compareRatios(share, parseRatio('0.5'))).toBe(-1);
    expect(baseShareAt('1', '0.5', `1.${'0'.repeat(36)}1`)).toBeNull();
  });

  const priced = (value: string) => ({
    ...ready,
    pool: {
      ...ready.pool,
      base: { ...ready.pool.base, decimals: 0, symbol: 'BASE' },
      quote: { ...ready.pool.quote, symbol: 'QUOTE' },
    },
    price: exact('4'),
    valueUsd: exact(value),
    amounts: { base: '1', quote: '0' },
  });
  // A range from 1 to 9 around a price of 4 needs exactly 40% in base, by the square-root formula.
  const squareSettings = { ...settings, zapRangeLow: '-75', zapRangeHigh: '125' };

  it('keeps cents beyond the safe integer limit and adds unrounded batch estimates', () => {
    expect(rebalanceSpec([priced('9007199254740993.10')], squareSettings, done).rows({})).toContainEqual({
      label: 'Swap',
      value: '$3,602,879,701,896,393.24 QUOTE → BASE',
    });
    const spec = rebalanceSpec([priced('10.01'), priced('10.01')], squareSettings, done);
    expect(spec.rows({})).toContainEqual({ label: 'Swaps', value: '$0.01' });
  });
});
