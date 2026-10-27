import { describe, expect, it } from 'vitest';
import { ZAP_STRATEGIES, zapQuoteQuerySchema } from './quotes.ts';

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
