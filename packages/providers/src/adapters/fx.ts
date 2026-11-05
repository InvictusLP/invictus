import { z } from 'zod';
import { sourcesFor } from '../allocation.ts';
import { firstAnswer } from '../resolve.ts';
import { type Answered, callJson, type Deps } from './call.ts';

/** What a rate source read: the currencies asked that it has, as positive decimal text per US dollar. */
export type FxAnswer = {
  /** ISO 4217 code (upper case) to how much of it one US dollar buys. */
  rates: Record<string, string>;
  /** The day the source published these rates, `YYYY-MM-DD`. */
  publishedOn: string;
};

const MAX_RATES = 1_000;
const MAX_CODE = 40;
/** The year 2100: a timestamp past it is no publication day. */
const MAX_UNIX_S = 4_102_444_800;
const day = z.iso.date();
/** Rates arrive as the text the source wrote (see `callJson`), so a float never stands for a rate. */
const table = z
  .record(z.string().max(MAX_CODE), z.string().max(MAX_CODE))
  .refine((rates) => Object.keys(rates).length <= MAX_RATES);

/** A rate as the digits the source wrote; text that is not a positive plain decimal (an exponent, zero) is no rate. */
const rateText = (text: string): string | undefined =>
  /^\d{1,15}(\.\d{1,18})?$/.test(text) && /[1-9]/.test(text) ? text : undefined;

/** The asked currencies found in a table keyed by `key(currency)`, or why there are none. */
const pick = (
  rates: Record<string, string>,
  currencies: readonly string[],
  key: (currency: string) => string,
  publishedOn: string,
  deps: Deps,
  source: 'exchangerate-api' | 'frankfurter' | 'exchange-api',
): Answered<FxAnswer> => {
  const found = Object.fromEntries(
    currencies.flatMap((currency) => {
      const value = rates[key(currency)];
      const text = value === undefined ? undefined : rateText(value);
      return text === undefined ? [] : [[currency, text] as const];
    }),
  );
  return Object.keys(found).length === 0
    ? { reading: { unavailable: 'source has no rate for the currencies asked' }, cost: 1 }
    : { reading: { value: { rates: found, publishedOn }, source, observedAt: deps.now() }, cost: 1 };
};

const exchangerateApi = z.object({
  result: z.literal('success'),
  base_code: z.literal('USD'),
  // Numbers arrive as text (see `table`): a count of seconds is read from its digits.
  time_last_update_unix: z
    .string()
    .regex(/^\d{1,10}$/)
    .transform(Number)
    .pipe(z.int().positive().max(MAX_UNIX_S)),
  rates: table,
});

/** ExchangeRate-API's open endpoint: all rates against the US dollar, published once a day. */
export const exchangerateApiRates = async (deps: Deps, currencies: readonly string[]): Promise<Answered<FxAnswer>> => {
  const fetched = await callJson(deps, 'https://open.er-api.com/v6/latest/USD', exchangerateApi, {
    numbersAsText: true,
  });
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const published = new Date(fetched.body.time_last_update_unix * 1000).toISOString().slice(0, 10);
  return pick(fetched.body.rates, currencies, (c) => c, published, deps, 'exchangerate-api');
};

const frankfurter = z.object({ base: z.literal('USD'), date: day, rates: table });

/** Frankfurter's European Central Bank reference rates, only for the currencies asked. */
export const frankfurterRates = async (deps: Deps, currencies: readonly string[]): Promise<Answered<FxAnswer>> => {
  const symbols = currencies.map(encodeURIComponent).join(',');
  const fetched = await callJson(
    deps,
    `https://api.frankfurter.dev/v1/latest?base=USD&symbols=${symbols}`,
    frankfurter,
    { numbersAsText: true },
  );
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  return pick(fetched.body.rates, currencies, (c) => c, fetched.body.date, deps, 'frankfurter');
};

const exchangeApi = z.object({ date: day, usd: table });
const EXCHANGE_API_MIRRORS = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
  'https://latest.currency-api.pages.dev/v1/currencies/usd.json',
] as const;

/** The free exchange-api: the jsDelivr copy first, the Cloudflare Pages copy when that one does not answer. */
export const exchangeApiRates = async (deps: Deps, currencies: readonly string[]): Promise<Answered<FxAnswer>> => {
  let cost = 0;
  let reason = 'no mirror asked';
  for (const url of EXCHANGE_API_MIRRORS) {
    const fetched = await callJson(deps, url, exchangeApi, { numbersAsText: true });
    cost += 1;
    if ('unavailable' in fetched) {
      reason = fetched.unavailable;
      continue;
    }
    const answered = pick(
      fetched.body.usd,
      currencies,
      (c) => c.toLowerCase(),
      fetched.body.date,
      deps,
      'exchange-api',
    );
    return { ...answered, cost };
  }
  return { reading: { unavailable: reason }, cost };
};

const READERS = {
  'exchangerate-api': exchangerateApiRates,
  frankfurter: frankfurterRates,
  'exchange-api': exchangeApiRates,
} as const;

/**
 * What one US dollar buys in each currency asked, from the first source of the allocation that answers. The field is
 * global, so its order is the same on every chain.
 */
export const fiatRates = (deps: Deps, currencies: readonly string[]): Promise<Answered<FxAnswer>> =>
  firstAnswer(sourcesFor('fiat-rates', 'ethereum'), (source) =>
    source in READERS ? READERS[source as keyof typeof READERS](deps, currencies) : undefined,
  );
