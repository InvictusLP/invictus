import type { ExchangeRates } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { rateOf } from './fx';

const source = { name: 'Source', url: 'https://example.com', publishedOn: '2026-10-29' };
const answer = (perUsd: ExchangeRates['rates'][number]['perUsd']): ExchangeRates => ({
  base: 'USD',
  rates: [{ currency: 'EUR', perUsd }],
  source,
});

describe('the rate a currency converts at', () => {
  it('converts at an exact rate of the API', () => {
    expect(rateOf(answer({ status: 'exact', value: '0.92', observedAt: 1 }), 'eur')).toBe('0.92');
  });

  it('keeps US dollars for USD, before an answer, for a currency left out, or for a rate that is not exact', () => {
    const exact = answer({ status: 'exact', value: '0.92', observedAt: 1 });
    expect(rateOf(exact, 'usd')).toBeNull();
    expect(rateOf(undefined, 'eur')).toBeNull();
    expect(rateOf(exact, 'idr')).toBeNull();
    for (const perUsd of [
      { status: 'stale', value: '0.92', observedAt: 1 },
      { status: 'provisional', value: '0.92', observedAt: 1, source: 'one' },
      { status: 'unavailable', reason: 'No rate source answered.' },
    ] as const)
      expect(rateOf(answer(perUsd), 'eur')).toBeNull();
  });
});
