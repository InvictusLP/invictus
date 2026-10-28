// A value a user types into a setting, or that comes back from the browser's storage. Each is text, never a
// floating-point number, and is kept only when its whole text has the right shape and lies inside the bounds that
// make sense for it. Anything else is refused: nothing is trimmed, rounded or repaired into a value.

const within = (text: string, shape: RegExp, least: number, most: number) =>
  shape.test(text) && Number(text) >= least && Number(text) <= most;

/** A slippage in percent: from 0.01 to 50, to two decimals. */
export const isSlippage = (text: string) => within(text, /^\d{1,2}(\.\d{1,2})?$/, 0.01, 50);

/** The most a confirmed swap may pay below the best route when that route fails, in percent: from 0.01 to 10. */
export const isSwapLoss = (text: string) => within(text, /^\d{1,2}(\.\d{1,2})?$/, 0.01, 10);

/** The most a trade may move the price, in percent: from 0.01 to 50, to two decimals. */
export const isPriceImpact = (text: string) => within(text, /^\d{1,2}(\.\d{1,2})?$/, 0.01, 50);

/** A fee limit in US dollars: from 0.01 to 1,000, to two decimals. */
export const isGasLimit = (text: string) => within(text, /^\d{1,4}(\.\d{1,2})?$/, 0.01, 1000);

/** The lowest and the highest edge a range may have, as a distance from the price in percent. */
export const RANGE_EDGE_LIMIT = 100;

/** One edge of a range as a signed distance from the price in percent: from -100 to 100, to one decimal. */
export const isRangeEdge = (text: string) =>
  within(text, /^-?\d{1,3}(\.\d)?$/, -RANGE_EDGE_LIMIT, RANGE_EDGE_LIMIT) && text !== '-0' && text !== '-0.0';

/** A range: two edges, the lower one below the upper one. */
export const isRange = (low: string, high: string) =>
  isRangeEdge(low) && isRangeEdge(high) && Number(low) < Number(high);

/**
 * The range of a zap: a range that holds the current price, so its lower edge is at or below the price and its upper
 * edge at or above it. A zap deposits around the price; a range that lies wholly to one side of it would hold one
 * token only and could not be sent as a zap.
 */
export const isZapRange = (low: string, high: string) => isRange(low, high) && Number(low) <= 0 && Number(high) >= 0;

/**
 * An RPC endpoint a user may set. It is an address the wallet will send signed transactions to, so the rule is
 * narrow: `https` or `wss` only, a host with a dot in it, no user name or password in the address, no spaces or
 * control characters, and at most 512 characters. A key in the path or the query, as providers give it, is allowed.
 */
export const isRpcUrl = (text: string) => {
  // A space, a control character (code 32 or below, or 127) or a character that could end a quoted attribute.
  const unsafe =
    [...text].some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) || /[<>"'`\\]/.test(text);
  if (text.length === 0 || text.length > 512 || unsafe) return false;
  try {
    const url = new URL(text);
    return (
      (url.protocol === 'https:' || url.protocol === 'wss:') &&
      url.username === '' &&
      url.password === '' &&
      /^[a-z0-9.-]+$/i.test(url.hostname) &&
      url.hostname.includes('.') &&
      !url.hostname.startsWith('.') &&
      !url.hostname.endsWith('.')
    );
  } catch {
    return false;
  }
};
