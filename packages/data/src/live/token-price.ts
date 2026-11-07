import type { Measured } from '@invictus/contracts';
import { type InvictusEnv, tokenPriceKey, topicChannel } from '@invictus/contracts/internal';
import type { LiveCall, LivePort } from './port.ts';
import { TOKEN_PRICE_SET } from './scripts/token-price-set.ts';

const priceCall = (
  env: InvictusEnv,
  token: string,
  rev: number,
  price: Measured<string>,
): Extract<LiveCall, { script: string }> => {
  if (!Number.isSafeInteger(rev) || rev < 0) throw new RangeError('a price revision is a block number');
  return {
    script: TOKEN_PRICE_SET,
    keys: [tokenPriceKey(env, token)],
    args: [topicChannel(env, `token/${token}`), JSON.stringify({ rev, price }), String(rev), JSON.stringify(price)],
  };
};

/**
 * Stores a token's USD price under the revision of the flush that produced it (a block number) and pushes it on the
 * token's topic, only if the revision is newer and the price differs from the held one. Call it after the flush has
 * committed. Returns whether a price was pushed.
 */
export async function publishTokenPrice(
  port: LivePort,
  env: InvictusEnv,
  token: string,
  rev: number,
  price: Measured<string>,
): Promise<boolean> {
  const { script, keys, args } = priceCall(env, token, rev, price);
  return (await port.run(script, keys, args)) === 1;
}

/**
 * `publishTokenPrice` for many tokens at one revision, `batch` of them per round trip, each token as alone: a retry
 * of the batch pushes only the prices that still differ. Returns the tokens whose price was pushed, in input order.
 */
export async function publishTokenPrices(
  port: LivePort,
  env: InvictusEnv,
  rev: number,
  prices: ReadonlyMap<string, Measured<string>>,
  batch: number,
): Promise<string[]> {
  if (!Number.isInteger(batch) || batch < 1) throw new RangeError('a batch holds at least one price');
  const entries = [...prices];
  const pushed: string[] = [];
  for (let start = 0; start < entries.length; start += batch) {
    const chunk = entries.slice(start, start + batch);
    const answers = await port.pipeline(chunk.map(([token, price]) => priceCall(env, token, rev, price)));
    chunk.forEach(([token], i) => {
      if (answers[i] === 1) pushed.push(token);
    });
  }
  return pushed;
}
