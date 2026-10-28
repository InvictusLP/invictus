// Display text for exact values, by the table in DESIGN.md 9. Every amount arrives as a decimal string and is handled
// as digits, never as a floating-point number. This file formats and never calculates: it rounds for display only,
// and a caller shows the exact value in a tooltip or a detail view. The one product is a USD amount times the rate of
// the currency a user chose (`lib/fx.ts`), and it is exact.

import { type Money, times, USD } from './fx';

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

type Parts = { negative: boolean; int: string; frac: string };

/** The parts of a decimal string, or null when the text is not one. */
const parse = (value: string): Parts | null => {
  const match = DECIMAL.exec(value.trim());
  if (!match) return null;
  const int = (match[2] ?? '0').replace(/^0+(?=\d)/, '');
  return { negative: match[1] === '-', int, frac: match[3] ?? '' };
};

/** The value as an integer number of 10^-places, rounded half away from zero. The sign is not included. */
const scaled = ({ int, frac }: Parts, places: number): bigint => {
  const kept = frac.slice(0, places).padEnd(places, '0');
  const units = BigInt(int + kept);
  return (frac[places] ?? '0') >= '5' ? units + 1n : units;
};

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** A rounded value with a fixed number of decimals and thousands separators. */
const fixed = (parts: Parts, places: number): string => {
  const digits = scaled(parts, places)
    .toString()
    .padStart(places + 1, '0');
  const int = group(digits.slice(0, digits.length - places));
  return places === 0 ? int : `${int}.${digits.slice(-places)}`;
};

const COMPACT = [
  { suffix: 'K', digits: 4 },
  { suffix: 'M', digits: 7 },
  { suffix: 'B', digits: 10 },
  { suffix: 'T', digits: 13 },
] as const;

/** The value in tenths of a unit of 10^(digits - 1), rounded: the point moves `digits - 1` places to the left. */
const tenthsOf = ({ int, frac }: Parts, digits: number): bigint => {
  const padded = int.padStart(digits, '0');
  const cut = padded.length - (digits - 1);
  return scaled({ negative: false, int: padded.slice(0, cut), frac: padded.slice(cut) + frac }, 1);
};

/** A sign only when a digit other than zero is left after rounding, so `-0.001` is `$0.00` and not `-$0.00`. */
const signed = (negative: boolean, text: string) => (negative && /[1-9]/.test(text) ? `-${text}` : text);

/** A USD amount in the currency of `money`: times its rate, or as it is for USD. */
const inMoney = (value: string, money: Money) => (money.rate ? (times(value, money.rate) ?? value) : value);

/** A number written here, `1,234.5`, with the marks of `money` and its sign: `Rp1.234,5`. */
const written = (money: Money, number: string, suffix = '') =>
  `${money.symbol}${money.point === '.' ? number : number.replace(/[.,]/g, (mark) => (mark === '.' ? ',' : '.'))}${suffix}`;

/**
 * `$1.2M`, `$34.5K`, `$812`, `$0.42`: a USD amount for a table, in the currency of `money`. Below 100 it keeps the
 * cents.
 */
export const formatUsd = (value: string, money: Money = USD): string | null => {
  const parts = parse(inMoney(value, money));
  if (!parts) return null;
  let unit = COMPACT.findLastIndex(({ digits }) => parts.int.length >= digits);
  if (unit === -1) {
    const text = fixed(parts, parts.int.length >= 3 ? 0 : money.places);
    // 999.6 rounds to 1,000, which is still written in full.
    return signed(parts.negative, written(money, text));
  }
  // Three digits at most, `$206K` and `Rp206 jt`, so a figure fits half a phone even in rupiah. 999.6K rounds to
  // 1000K, which is 1.0M.
  const whole = (at: number) => tenthsOf(parts, (COMPACT[at]?.digits ?? 4) + 1);
  if (whole(unit) >= 1000n && unit < COMPACT.length - 1) unit += 1;
  const tenths = tenthsOf(parts, COMPACT[unit]?.digits ?? 4);
  const text = tenths.toString();
  const number = tenths >= 1000n ? group(whole(unit).toString()) : `${text.slice(0, -1)}.${text.slice(-1)}`;
  return signed(parts.negative, written(money, number, money.units[unit] ?? ''));
};

/** Token quantities in tables: `2K`, `2.1M`, `2.13M`, with at most two decimals and no trailing zeros. */
export const formatTokenAmount = (value: string): string | null => {
  const parts = parse(value);
  if (!parts) return null;
  const rounded = scaled(parts, 2);
  if (rounded === 0n && /[1-9]/.test(parts.int + parts.frac)) return parts.negative ? '>-0.01' : '<0.01';
  let unit = COMPACT.findLastIndex(({ digits }) => parts.int.length >= digits);
  if (unit === -1 && rounded >= 100_000n) unit = 0;
  const atUnit = (index: number): Parts => {
    const shift = (COMPACT[index]?.digits ?? 1) - 1;
    const digits = parts.int.padStart(shift + 1, '0');
    const cut = digits.length - shift;
    return { negative: parts.negative, int: digits.slice(0, cut), frac: digits.slice(cut) + parts.frac };
  };
  if (unit >= 0 && scaled(atUnit(unit), 2) >= 100_000n && unit < COMPACT.length - 1) unit += 1;
  const text = fixed(unit === -1 ? parts : atUnit(unit), 2).replace(/\.?0+$/, '');
  return signed(parts.negative, `${text}${unit === -1 ? '' : (COMPACT[unit]?.suffix ?? '')}`);
};

/** `233,921`: a whole count, such as points, with thousands separators. Null when the text is not one. */
export const formatCount = (value: string): string | null =>
  /^\d+$/.test(value) ? group(value.replace(/^0+(?=\d)/, '')) : null;

/** `$116,002`: a USD amount in full, to the dollar, for a large total a view is about (owner, 2026-10-15). */
export const formatUsdDollars = (value: string, money: Money = USD): string | null => {
  const parts = parse(inMoney(value, money));
  return parts ? signed(parts.negative, written(money, fixed(parts, 0))) : null;
};

/** `$91,234.56`, `Rp1,649,750,000`: an amount in full with the cents of its currency, for the one figure a view is about. */
export const formatUsdCents = (value: string, money: Money = USD): string | null => {
  const parts = parse(inMoney(value, money));
  return parts ? signed(parts.negative, written(money, fixed(parts, money.places))) : null;
};

/**
 * `$100`, `$25`, `$2.5K`, `$1K`: a whole amount of dollars a user chose, such as the zap amount. It has no cents, and
 * a round thousand has no `.0`.
 */
export const formatUsdWhole = (dollars: number): string => {
  if (dollars < 1000) return `$${Math.trunc(dollars)}`;
  return (formatUsd(String(Math.trunc(dollars))) ?? `$${Math.trunc(dollars)}`).replace('.0', '');
};

const SUBSCRIPT = '₀₁₂₃₄₅₆₇₈₉';
/** Four or more zeros after the point are written as a count in subscript: `0.000001051` reads `0.0₅1051`. */
const MANY_ZEROS = /^0\.(0{4,})(\d+)$/;
const subscriptZeros = (text: string): string => {
  const match = MANY_ZEROS.exec(text);
  if (!match) return text;
  const count = String(match[1]?.length ?? 0).replace(/\d/g, (digit) => SUBSCRIPT[Number(digit)] ?? digit);
  return `0.0${count}${match[2]}`;
};

/**
 * A price: two decimals from 2 up, four between 1 and 2, four significant digits below 1. A long run of zeros after
 * the point is counted in subscript (owner, 2026-10-23), so a tiny price does not take up the width of the view.
 */
export const formatPrice = (value: string): string | null => {
  const parts = parse(value);
  if (!parts) return null;
  if (parts.int !== '0') return signed(parts.negative, fixed(parts, parts.int === '1' ? 4 : 2));
  const leadingZeros = parts.frac.search(/[1-9]/);
  if (leadingZeros === -1) return '0';
  return signed(parts.negative, subscriptZeros(fixed(parts, leadingZeros + 4)));
};

/** `$0.0₅1051`: a USD price, written as {@link formatPrice} writes it, in the currency of `money`. */
export const formatUsdPrice = (value: string, money: Money = USD): string | null => {
  const converted = inMoney(value, money);
  // A currency without cents writes a price of a thousand units or more in whole units: `Rp768,505`.
  if (money.places === 0 && (parse(converted)?.int.length ?? 0) >= 4) return formatUsdDollars(value, money);
  const text = formatPrice(converted);
  return text === null ? null : text.startsWith('-') ? `-${written(money, text.slice(1))}` : written(money, text);
};

/** A price the chart drew as a number, written as {@link formatPrice} writes it. */
export const formatChartPrice = (value: number): string =>
  formatPrice(value.toFixed(Math.min(20, Math.max(2, 4 - Math.floor(Math.log10(Math.abs(value) || 1)))))) ??
  String(value);

/** `+4.21%`, `-0.87%`: a change, always signed. Zero has no sign. */
export const formatChange = (percent: string): string | null => {
  const parts = parse(percent);
  if (!parts) return null;
  const text = fixed(parts, 2);
  if (/^[0.,]*$/.test(text)) return '0.00%';
  return `${parts.negative ? '-' : '+'}${text}%`;
};

/** `0.30%`, `3.00%`: a pool's fee, always with two decimals so a column of fees lines up. */
export const formatFee = (percent: string): string | null => {
  const parts = parse(percent);
  return parts ? `${fixed(parts, 2)}%` : null;
};

/** `12.4%`: a yearly rate, with one decimal. Its column or its label says that it is an APR. */
export const formatApr = (percent: string): string | null => {
  const parts = parse(percent);
  return parts ? `${signed(parts.negative, fixed(parts, 1))}%` : null;
};

/** `0x7a4e…3f2c`: the first six and the last four characters of an address. */
export const shortAddress = (address: string): string =>
  address.length <= 12 ? address : `${address.slice(0, 6)}…${address.slice(-4)}`;

const AGE_UNITS = [
  { seconds: 86_400, suffix: 'd' },
  { seconds: 3_600, suffix: 'h' },
  { seconds: 60, suffix: 'm' },
] as const;

/** `3d`, `5h`, `12m`, `40s`: how long ago, from whole seconds. */
export const formatAge = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  for (const unit of AGE_UNITS) if (whole >= unit.seconds) return `${Math.floor(whole / unit.seconds)}${unit.suffix}`;
  return `${whole}s`;
};

/**
 * A USD amount in full, with nothing rounded away: `1123456.5` is `$1,123,456.5`. It is what a compact figure such as
 * `$1.1M` stands for, shown where the exact amount is asked for.
 */
export const formatUsdExact = (value: string, money: Money = USD): string | null => {
  const parts = parse(inMoney(value, money));
  if (!parts) return null;
  // A converted amount is only as exact as its rate: it keeps the smallest unit of its currency and no more.
  if (money.rate) return signed(parts.negative, written(money, fixed(parts, money.places)));
  const frac = parts.frac.replace(/0+$/, '');
  return signed(parts.negative, written(money, `${group(parts.int)}${frac ? `.${frac}` : ''}`));
};

/** A moment as text that reads the same everywhere: `2026-07-26 14:03 UTC`. `seconds` is Unix time. */
export const formatMoment = (seconds: number): string =>
  `${new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const MINUTE = 60;
const HOUR = 3_600;
const DAY = 86_400;
/** A month of an age is 30 days and a year is 12 such months: an age is a length of time, not a date. */
const MONTH = 30 * DAY;
const YEAR = 12 * MONTH;

/**
 * An age in its two largest units: `2y 5mo`, `3mo 12d`, `12d 4h`, `5h 20m`, `3m 12s`, `40s`. Two units keep ages
 * apart that one unit would write the same, such as a pool of 3 minutes and a token of 3 minutes and 50 seconds, and
 * the units go up to months and years so an old pool is not written as hundreds of days. The second unit is left out
 * when it is zero.
 *
 * The work is the same for every age: at most five comparisons, one division and one remainder, with no loop and no
 * list (constant time).
 */
export const formatAgePair = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  if (whole >= YEAR) return pair(whole, YEAR, 'y', MONTH, 'mo');
  if (whole >= MONTH) return pair(whole, MONTH, 'mo', DAY, 'd');
  if (whole >= DAY) return pair(whole, DAY, 'd', HOUR, 'h');
  if (whole >= HOUR) return pair(whole, HOUR, 'h', MINUTE, 'm');
  if (whole >= MINUTE) return pair(whole, MINUTE, 'm', 1, 's');
  return `${whole}s`;
};

/** `whole` seconds as a count of `unit`, and what is left of it as a count of the next unit down. */
const pair = (whole: number, unit: number, suffix: string, next: number, nextSuffix: string): string => {
  const rest = Math.floor((whole % unit) / next);
  return rest === 0
    ? `${Math.floor(whole / unit)}${suffix}`
    : `${Math.floor(whole / unit)}${suffix} ${rest}${nextSuffix}`;
};

/**
 * `+$1.2K`, `-$34.50`, `$0.00`: a gain or a loss in USD. It always has its sign, so the direction is never told by
 * colour alone. Zero has none.
 */
export const formatResult = (value: string, money: Money = USD): string | null => {
  const text = formatUsd(value, money);
  if (text === null) return null;
  return text.startsWith('-') || !/[1-9]/.test(text) ? text : `+${text}`;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** `Oct 14`: a UTC day (`2026-10-14`) as text that reads the same everywhere. Null when the text is not a day. */
export const formatDay = (day: string): string | null => {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  const month = match ? MONTHS[Number(match[1]) - 1] : undefined;
  return match && month ? `${month} ${Number(match[2])}` : null;
};

/** `October 2026`: a month (`2026-10`) by name. Null when the text is not a month. */
export const formatMonth = (month: string): string | null => {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const name = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, 1),
  );
  return Number(match[2]) >= 1 && Number(match[2]) <= 12 ? `${name} ${match[1]}` : null;
};
