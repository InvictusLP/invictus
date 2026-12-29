import { describe, expect, it } from 'vitest';
import { ZAP_STRATEGIES, zapQuoteQuerySchema, zapQuoteSchema } from './quotes.ts';

describe('zap quote query', () => {
  it('requires both bounds for a custom range', () => {
    for (const bounds of [{}, { low: '0' }, { high: '2' }])
      expect(zapQuoteQuerySchema.safeParse({ range: 'custom', ...bounds }).success).toBe(false);
    expect(zapQuoteQuerySchema.safeParse({ range: 'custom', low: '0', high: '2' }).success).toBe(true);
  });

  it('requires weights for a custom strategy independently of the range', () => {
    for (const range of [{ range: 'full' }, { range: 'custom', low: '0', high: '2' }]) {
      expect(zapQuoteQuerySchema.safeParse({ ...range, strategy: 'custom' }).success).toBe(false);
      expect(zapQuoteQuerySchema.safeParse({ ...range, strategy: 'custom', weights: '0,99' }).success).toBe(true);
    }
    expect(zapQuoteQuerySchema.safeParse({ range: 'custom', strategy: 'custom', weights: '50,50' }).success).toBe(
      false,
    );
  });

  it('keeps the fields optional for other selections and preserves defaults', () => {
    const parsed = zapQuoteQuerySchema.parse({ range: 'full' });
    expect(parsed).toMatchObject({ amountBase: '0', amountQuote: '0', strategy: 'spot', slippage: 'auto' });
    for (const strategy of ZAP_STRATEGIES.filter((strategy) => strategy !== 'custom')) {
      expect(zapQuoteQuerySchema.safeParse({ range: 'full', strategy }).success).toBe(true);
      expect(zapQuoteQuerySchema.safeParse({ range: 'full', strategy, low: '0', weights: '50,50' }).success).toBe(true);
    }
    expect(zapQuoteQuerySchema.safeParse({ range: 'full', low: 'bad' }).success).toBe(false);
    expect(zapQuoteQuerySchema.safeParse({ range: 'full', weights: '100' }).success).toBe(false);
  });
});

describe('zap quote fees', () => {
  it('preserves measurement status and unavailable reasons for platform USD fees', () => {
    const exact = (value: string) => ({ status: 'exact', value, observedAt: 1 });
    const fees = {
      networkUsd: exact('0.01'),
      transactions: 1,
      platformFeePercent: '0.5',
      platformFeeUsd: exact('1'),
      platformDiscountUsd: exact('0'),
      platformOpenUsd: exact('1'),
      discountEndsAt: null,
      takenBy: 'swap',
    };
    const schema = zapQuoteSchema.shape.fees;
    for (const field of ['transactions', 'platformFeePercent', 'takenBy']) {
      const missing = { status: 'unavailable', reason: 'No plan yet' };
      expect(schema.parse({ ...fees, [field]: missing })[field as keyof typeof fees]).toEqual(missing);
      expect(schema.safeParse({ ...fees, [field]: { ...missing, value: 0 } }).success).toBe(false);
    }
    for (const field of ['platformFeeUsd', 'platformDiscountUsd', 'platformOpenUsd']) {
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
        const result = { ...fees, [field]: value };
        expect(schema.parse(result)).toEqual(result);
      }
      for (const value of [null, '1', 1, { status: 'unavailable' }, { status: 'exact', value: '1' }])
        expect(schema.safeParse({ ...fees, [field]: value }).success).toBe(false);
    }
  });
});
