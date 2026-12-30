/**
 * A result as `formatResult` writes it, cut to what a day of the calendar can hold on a phone: `+$1.1K` is `+1.1K`,
 * `-$41.18` is `-41`, `+Rp10,3 jt` is `+10jt`. The sign always stays; the currency is in the total over the month. A text
 * of another shape comes back as it is.
 */
export const shortResult = (text: string): string => {
  const match = /^([+-]?)[^\d+-]*(\d{1,3})(?:([.,])(\d{1,2}))?\s*(\D*)$/.exec(text);
  if (!match) return text;
  const [, sign = '', whole = '', point = '', part = '', unit = ''] = match;
  // From ten up the decimals are left out, rounded: they do not fit, and the day has the full amount.
  const number =
    whole.length > 1 || !part ? String(Math.round(Number(`${whole}.${part || 0}`))) : `${whole}${point}${part}`;
  return `${sign}${number}${unit}`;
};
