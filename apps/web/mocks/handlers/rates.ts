// `GET /v1/rates`: what one US dollar is worth, as the API would answer it from the source it last read. The rates
// are fixed so the preview reads the same whenever it is opened; the error scenario has no source at all.
import { type ExchangeRates, exchangeRatesSchema } from '@invictus/contracts';
import type { MockResponse, Scenario } from './pools.ts';

const RATES = { EUR: '0.9214', IDR: '16285' } as const;

export const exchangeRates = (scenario: Scenario, now: number): MockResponse => {
  const read = scenario !== 'error-500';
  const body: ExchangeRates = {
    base: 'USD',
    rates: Object.entries(RATES).map(([currency, value]) => ({
      currency,
      perUsd: read
        ? { status: 'exact', value, observedAt: now }
        : { status: 'unavailable', reason: 'No rate source answered.' },
    })),
    source: read
      ? {
          name: 'ExchangeRate-API',
          url: 'https://www.exchangerate-api.com',
          publishedOn: new Date(now * 1000).toISOString().slice(0, 10),
        }
      : null,
  };
  return { status: 200, body: exchangeRatesSchema.parse(body) };
};
