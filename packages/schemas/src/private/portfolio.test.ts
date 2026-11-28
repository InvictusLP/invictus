import { describe, expect, it } from 'vitest';
import { positionListSchema, positionReplaySchema } from './portfolio.ts';

const exact = { status: 'exact', value: '-1.25', observedAt: 1 };
const unavailable = { status: 'unavailable', reason: 'no price route' };
const candle = { at: 1, open: '1', high: '2', low: '1', close: '2' };
const replay = {
  id: 'position-1',
  prices: ['1', '2'],
  lead: 1,
  rangeLow: '1',
  rangeHigh: '2',
  candles: [candle, candle],
  pnlUsd: [null, exact],
  events: [],
  asOf: 1,
};

describe('position replay', () => {
  it('requires one P&L sample for every candle, preserving the 2..96 bounds', () => {
    for (const length of [2, 96]) {
      const response = { ...replay, candles: Array(length).fill(candle), pnlUsd: Array(length).fill(null) };
      expect(positionReplaySchema.safeParse(response).success).toBe(true);
      const result = positionReplaySchema.safeParse({ ...response, pnlUsd: Array(length === 2 ? 3 : 95).fill(null) });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(['pnlUsd']);
    }
    for (const length of [1, 97])
      expect(
        positionReplaySchema.safeParse({
          ...replay,
          candles: Array(length).fill(candle),
          pnlUsd: Array(length).fill(null),
        }).success,
      ).toBe(false);
  });

  it('distinguishes unavailable valuations from samples before the position opened', () => {
    expect(positionReplaySchema.parse(replay).pnlUsd).toEqual([null, exact]);
    const response = { ...replay, pnlUsd: [null, unavailable] };
    expect(positionReplaySchema.parse(response).pnlUsd).toEqual([null, unavailable]);
    expect(positionReplaySchema.safeParse({ ...replay, pnlUsd: [null, '0'] }).success).toBe(false);
    expect(positionReplaySchema.safeParse({ ...replay, pnlUsd: [null, { ...unavailable, value: '0' }] }).success).toBe(
      false,
    );
  });
});

describe('position price', () => {
  it('preserves valuation status and refuses bare or fabricated prices', () => {
    const schema = positionListSchema.shape.positions.element.shape.price;
    for (const price of [exact, unavailable]) expect(schema.parse(price)).toEqual(price);
    for (const price of ['0', null, { ...unavailable, value: '0' }])
      expect(schema.safeParse(price).success).toBe(false);
  });
});

describe('position range', () => {
  it('preserves measured USD bounds and null for a gridless position', () => {
    const schema = positionListSchema.shape.positions.element.pick({ rangeLow: true, rangeHigh: true });
    for (const bounds of [
      { rangeLow: exact, rangeHigh: exact },
      { rangeLow: unavailable, rangeHigh: unavailable },
      { rangeLow: exact, rangeHigh: unavailable },
      { rangeLow: null, rangeHigh: null },
    ])
      expect(schema.parse(bounds)).toEqual(bounds);
    for (const field of ['rangeLow', 'rangeHigh'])
      for (const value of ['0', { ...unavailable, value: '0' }, undefined])
        expect(schema.safeParse({ rangeLow: exact, rangeHigh: exact, [field]: value }).success).toBe(false);
  });
});
