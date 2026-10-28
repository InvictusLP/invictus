// The rates that turn a USD amount into the currency a user chose (owner, 2026-10-24: three sources, each one the
// fallback of the one before). Every source publishes once a day, so the rates are read once an hour at most and kept
// in this browser; a reload inside the hour reads nothing. Until a rate is known, amounts stay in US dollars with their
// own sign: a figure is never shown in a currency it was not converted to.
import { z } from 'zod';
import type { CURRENCIES } from './preference-values';

export type Currency = (typeof CURRENCIES)[number];

/** How a currency is written: its sign, the decimals of its smallest unit, its decimal mark and its compact units. */
type Written = { symbol: string; places: number; point: '.' | ','; units: readonly [string, string, string, string] };

/** How an amount is written, and the rate from USD (null for USD itself, which is not converted). */
export type Money = Written & { currency: Currency; rate: string | null };

const ENGLISH_UNITS = ['K', 'M', 'B', 'T'] as const;
/**
 * The rupiah as it is written in Indonesia (owner, 2026-10-24): a point between thousands and a comma before
 * decimals, the units ribu, juta, miliar and triliun, and no cents, which are not in use.
 */
export const WRITTEN: Record<Currency, Written> = {
  usd: { symbol: '$', places: 2, point: '.', units: ENGLISH_UNITS },
  eur: { symbol: '€', places: 2, point: '.', units: ENGLISH_UNITS },
  idr: { symbol: 'Rp', places: 0, point: ',', units: [' rb', ' jt', ' M', ' T'] },
};

export const USD: Money = { currency: 'usd', ...WRITTEN.usd, rate: null };

/** The rates of every currency other than USD, as decimal strings, with where and when they were read. */
export type Rates = { source: string; url: string; date: string; rates: Record<Exclude<Currency, 'usd'>, string> };

const rate = z.number().positive().finite();
const day = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);
/** A rate as a decimal string. The rates of these currencies are never small enough for `1e-7` notation. */
const decimalOf = (value: number) => String(value);

const SOURCES: readonly { url: string; read: (body: unknown) => Rates | null }[] = [
  {
    // Its free tier asks for a link to it wherever its rates are shown: the currency setting names the source.
    url: 'https://open.er-api.com/v6/latest/USD',
    read: (body) => {
      const parsed = z
        .object({
          result: z.literal('success'),
          time_last_update_unix: z.number(),
          rates: z.object({ EUR: rate, IDR: rate }),
        })
        .safeParse(body);
      return parsed.success
        ? {
            source: 'ExchangeRate-API',
            url: 'https://www.exchangerate-api.com',
            date: day(parsed.data.time_last_update_unix),
            rates: { eur: decimalOf(parsed.data.rates.EUR), idr: decimalOf(parsed.data.rates.IDR) },
          }
        : null;
    },
  },
  {
    url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,IDR',
    read: (body) => {
      const parsed = z.object({ date: z.string().max(10), rates: z.object({ EUR: rate, IDR: rate }) }).safeParse(body);
      return parsed.success
        ? {
            source: 'Frankfurter',
            url: 'https://frankfurter.dev',
            date: parsed.data.date,
            rates: { eur: decimalOf(parsed.data.rates.EUR), idr: decimalOf(parsed.data.rates.IDR) },
          }
        : null;
    },
  },
  // The same data from two hosts, as its own documentation advises: the CDN first, its mirror when the CDN fails.
  ...[
    'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json',
    'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json',
  ].map((url) => ({
    url,
    read: (body: unknown): Rates | null => {
      const parsed = z.object({ date: z.string().max(10), usd: z.object({ eur: rate, idr: rate }) }).safeParse(body);
      return parsed.success
        ? {
            source: 'Exchange API',
            url: 'https://github.com/fawazahmed0/exchange-api',
            date: parsed.data.date,
            rates: { eur: decimalOf(parsed.data.usd.eur), idr: decimalOf(parsed.data.usd.idr) },
          }
        : null;
    },
  })),
];

/** The rates from the first source that answers with valid ones. Throws when none does. */
export async function fetchRates(signal?: AbortSignal): Promise<Rates> {
  for (const source of SOURCES) {
    try {
      const timeout = AbortSignal.timeout(8000);
      const response = await fetch(source.url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      const rates = response.ok ? source.read(await response.json()) : null;
      if (rates) return rates;
    } catch (cause) {
      // A request the caller cancelled stops the chain; any other failure moves on to the next source.
      if (signal?.aborted) throw cause;
    }
  }
  throw new Error('No exchange rate source answered.');
}

const KEY = 'invictus:fx-rates';
const storedSchema = z.object({
  readAt: z.number(),
  rates: z.object({
    source: z.string().max(40),
    url: z.string().max(200),
    date: z.string().max(10),
    rates: z.object({ eur: z.string().regex(/^\d+(\.\d+)?$/), idr: z.string().regex(/^\d+(\.\d+)?$/) }),
  }),
});

/** The rates last read in this browser, with when (ms), or null. Storage is not trusted: it is checked. */
export const loadRates = (): { rates: Rates; readAt: number } | null => {
  try {
    const parsed = storedSchema.safeParse(JSON.parse(window.localStorage.getItem(KEY) ?? 'null'));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export const saveRates = (rates: Rates, readAt: number) => {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ rates, readAt }));
  } catch {
    // Storage is off or full: the rates are read again on the next visit.
  }
};

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/** `value × rate`, exact, as a decimal string: both are read as digits, never as floating-point numbers. */
export const times = (value: string, by: string): string | null => {
  const a = DECIMAL.exec(value.trim());
  const b = DECIMAL.exec(by);
  if (!a || !b) return null;
  const places = (a[3] ?? '').length + (b[3] ?? '').length;
  const digits = (BigInt((a[2] ?? '0') + (a[3] ?? '')) * BigInt((b[2] ?? '0') + (b[3] ?? '')))
    .toString()
    .padStart(places + 1, '0');
  const int = digits.slice(0, digits.length - places);
  const frac = digits.slice(digits.length - places);
  const negative = (a[1] === '-') !== (b[1] === '-');
  return `${negative ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
};
