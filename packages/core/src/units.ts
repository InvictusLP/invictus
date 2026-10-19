// ADR-0024: amounts are integers in the token's smallest unit; a decimal string converts to one exactly or not at all.

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

function checkDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new RangeError(`decimals must be an integer from 0 to 255, got ${decimals}`);
  }
}

/** Parses a decimal string such as `"1.5"` into smallest units. Refuses more fraction digits than `decimals`. */
export function parseUnits(text: string, decimals: number): bigint {
  checkDecimals(decimals);
  const match = DECIMAL.exec(text);
  if (!match) throw new SyntaxError(`not a decimal number: ${JSON.stringify(text)}`);
  const [, sign, whole = '', fraction = ''] = match;
  if (fraction.length > decimals) {
    throw new RangeError(`${text} has more than ${decimals} fraction digits`);
  }
  const units = BigInt(whole + fraction.padEnd(decimals, '0'));
  return sign ? -units : units;
}

/** Formats smallest units as an exact decimal string, without trailing zeros: `formatUnits(1500n, 3) === "1.5"`. */
export function formatUnits(value: bigint, decimals: number): string {
  checkDecimals(decimals);
  const sign = value < 0n ? '-' : '';
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}
