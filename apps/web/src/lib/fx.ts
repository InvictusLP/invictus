// How an amount is written in the currency a user chose. The rates come from the API (`GET /v1/rates`), never from a
// rate source in the browser (ADR-0123). Until a rate is exact, amounts stay in US dollars with their own sign: a
// figure is never shown in a currency it was not converted to.
import type { ExchangeRates } from '@invictus/contracts';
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

/**
 * The rate from USD of a chosen currency, or null while it cannot convert: USD itself, no answer yet, or a rate that is
 * not exact. A stale, disputed or unavailable rate keeps US dollars rather than show a figure it may not be.
 */
export const rateOf = (rates: ExchangeRates | undefined, currency: Currency): string | null => {
  if (currency === 'usd') return null;
  const perUsd = rates?.rates.find((rate) => rate.currency === currency.toUpperCase())?.perUsd;
  return perUsd?.status === 'exact' ? perUsd.value : null;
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
