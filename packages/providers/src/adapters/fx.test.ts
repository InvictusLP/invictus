import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { exchangeApiRates, exchangerateApiRates, fiatRates, frankfurterRates } from './fx.ts';

const ASKED = ['EUR', 'IDR'];

describe('exchangerateApiRates', () => {
  it('reads the asked currencies as decimal text with the day the source published them', async () => {
    const deps = fakeDeps({ body: fixture('exchangerate-api-latest-usd') });
    const { reading } = await exchangerateApiRates(deps, ASKED);
    expect(deps.urls).toEqual(['https://open.er-api.com/v6/latest/USD']);
    expect(reading).toEqual({
      value: { rates: { EUR: '0.889912', IDR: '18132.167129' }, publishedOn: '2026-11-05' },
      source: 'exchangerate-api',
      observedAt: 1_793_000_000,
    });
  });

  it('is unavailable when the source has none of the currencies, never a zero rate', async () => {
    const { reading } = await exchangerateApiRates(fakeDeps({ body: fixture('exchangerate-api-latest-usd') }), ['XYZ']);
    expect(reading).toEqual({ unavailable: 'source has no rate for the currencies asked' });
  });

  it('keeps the digits the source wrote, past what a float holds', async () => {
    const body = JSON.stringify({
      result: 'success',
      base_code: 'USD',
      time_last_update_unix: 1,
      rates: { EUR: 0 },
    }).replace('"EUR":0', '"EUR":0.889912123456789012');
    const { reading } = await exchangerateApiRates(fakeDeps({ body }), ['EUR']);
    expect(reading).toHaveProperty('value.rates', { EUR: '0.889912123456789012' });
  });

  it('refuses rates against another base and a timestamp no date can hold', async () => {
    const other = { result: 'success', base_code: 'EUR', time_last_update_unix: 1_793_836_951, rates: { USD: 1.1 } };
    const far = { ...other, base_code: 'USD', time_last_update_unix: 10_000_000_000_000 };
    for (const body of [other, far])
      expect((await exchangerateApiRates(fakeDeps({ body: JSON.stringify(body) }), ['USD'])).reading).toEqual({
        unavailable: 'answer has an unexpected shape',
      });
  });

  it('refuses an answer of the wrong shape and a failed one', async () => {
    const wrong = await exchangerateApiRates(fakeDeps({ body: '{"result":"error"}' }), ASKED);
    expect(wrong.reading).toEqual({ unavailable: 'answer has an unexpected shape' });
    expect((await exchangerateApiRates(fakeDeps({ status: 500 }), ASKED)).reading).toEqual({
      unavailable: 'status 500',
    });
  });
});

describe('frankfurterRates', () => {
  it('asks only for the currencies wanted and reads the reference day', async () => {
    const deps = fakeDeps({ body: fixture('frankfurter-latest-usd') });
    const { reading } = await frankfurterRates(deps, ASKED);
    expect(deps.urls).toEqual(['https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,IDR']);
    expect(reading).toMatchObject({ value: { rates: { EUR: '0.88755', IDR: '18129' }, publishedOn: '2026-11-04' } });
  });
});

describe('exchangeApiRates', () => {
  it('reads lower-case codes as upper-case ones and drops a rate with an exponent', async () => {
    const deps = fakeDeps({ body: fixture('exchange-api-usd') });
    const { reading } = await exchangeApiRates(deps, ['EUR', 'BTC']);
    expect(reading).toMatchObject({ value: { rates: { EUR: '0.89036459' }, publishedOn: '2026-11-04' } });
    // The BTC rate is written with an exponent in the fixture: it is dropped, not turned into a figure.
    expect(reading).toHaveProperty('value.rates', { EUR: '0.89036459' });
  });

  it('asks the second mirror only when the first has no answer', async () => {
    const urls: string[] = [];
    const answers = [{ status: 503 }, { status: 200, body: fixture('exchange-api-usd') }];
    const deps = {
      now: () => 1,
      fetch: async (url: string) => {
        urls.push(url);
        const a = answers.shift() ?? { status: 500 };
        return { status: a.status, retryAfterS: undefined, body: new TextEncoder().encode(a.body ?? '') };
      },
    };
    const answered = await exchangeApiRates(deps, ASKED);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain('currency-api.pages.dev');
    expect(answered.cost).toBe(2);
    expect(answered.reading).toMatchObject({ value: { rates: { EUR: '0.89036459' } } });
  });
});

describe('fiatRates', () => {
  it('stops at the first source that answers and asks the next only after a failure', async () => {
    const first = fakeDeps({ body: fixture('exchangerate-api-latest-usd') });
    expect((await fiatRates(first, ASKED)).reading).toMatchObject({ source: 'exchangerate-api' });
    expect(first.urls).toHaveLength(1);

    const urls: string[] = [];
    const deps = {
      now: () => 1,
      fetch: async (url: string) => {
        urls.push(url);
        const ok = url.includes('frankfurter');
        return {
          status: ok ? 200 : 500,
          retryAfterS: undefined,
          body: new TextEncoder().encode(ok ? fixture('frankfurter-latest-usd') : ''),
        };
      },
    };
    const answered = await fiatRates(deps, ASKED);
    expect(answered.reading).toMatchObject({ source: 'frankfurter' });
    expect(urls).toHaveLength(2);
    expect(answered.cost).toBe(2);
  });

  it('names every source and its reason when none answers', async () => {
    const { reading } = await fiatRates(fakeDeps({ status: 500 }), ASKED);
    expect(reading).toEqual({
      unavailable: 'exchangerate-api: status 500; frankfurter: status 500; exchange-api: status 500',
    });
  });
});
