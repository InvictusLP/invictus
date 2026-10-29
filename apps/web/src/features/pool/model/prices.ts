// Exact arithmetic on the decimal strings of the API, for what the workstation shows: the inverse of a price, the
// distance from one price to another, and a fraction of a largest value. Everything is bigint; a price becomes a
// floating-point number only where the chart library takes one.

/** A decimal string as a whole number and its count of decimals: `12.50` is 1250 and 2. Null for anything else. */
const parseDecimal = (text: string): { units: bigint; scale: number } | null => {
  const match = /^(-?)(\d{1,80})(?:\.(\d{1,80}))?$/.exec(text);
  if (!match) return null;
  const fraction = match[3] ?? '';
  const units = BigInt((match[2] ?? '0') + fraction);
  return { units: match[1] ? -units : units, scale: fraction.length };
};

const pow10 = (n: number) => 10n ** BigInt(n);

/** Adds decimal figures exactly, or returns null when any has no value to show. */
export const sumOf = (values: readonly (string | null)[]): string | null => {
  let units = 0n;
  let scale = 0;
  for (const value of values) {
    const parsed = value === null ? null : parseDecimal(value);
    if (!parsed) return null;
    const nextScale = Math.max(scale, parsed.scale);
    units = units * pow10(nextScale - scale) + parsed.units * pow10(nextScale - parsed.scale);
    scale = nextScale;
  }
  return writeDecimal(units, scale);
};

/** Writes `units / 10^scale` as a decimal string without trailing zeros. */
const writeDecimal = (units: bigint, scale: number): string => {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const whole = scale === 0 ? digits : digits.slice(0, -scale);
  const fraction = scale === 0 ? '' : digits.slice(-scale).replace(/0+$/, '');
  const body = fraction ? `${whole}.${fraction}` : whole;
  return negative && body !== '0' ? `-${body}` : body;
};

/**
 * One over a positive price, to `significant` significant digits, cut towards zero. The pool's own orientation never
 * changes (D48); this is only how an inverted view writes it.
 */
export const invertDecimal = (text: string, significant = 10): string | null => {
  const parsed = parseDecimal(text);
  if (!parsed || parsed.units <= 0n) return null;
  // 1 / (units / 10^scale) = 10^scale / units. Enough extra decimals that the quotient has `significant` digits.
  const extra = significant + parsed.units.toString().length;
  const quotient = (pow10(parsed.scale + extra) / parsed.units).toString();
  const cut = quotient.length > significant ? quotient.slice(0, significant) : quotient;
  return writeDecimal(BigInt(cut) * pow10(quotient.length - cut.length), extra);
};
