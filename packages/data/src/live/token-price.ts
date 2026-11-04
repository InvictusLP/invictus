import type { Measured } from '@invictus/contracts';
import { type InvictusEnv, tokenPriceKey, topicChannel } from '@invictus/contracts/internal';
import type { LivePort } from './port.ts';
import { TOKEN_PRICE_SET } from './scripts/token-price-set.ts';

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
  if (!Number.isSafeInteger(rev) || rev < 0) throw new RangeError('a price revision is a block number');
  const text = JSON.stringify(price);
  const pushed = await port.run(
    TOKEN_PRICE_SET,
    [tokenPriceKey(env, token)],
    [topicChannel(env, `token/${token}`), JSON.stringify({ rev, price }), String(rev), text],
  );
  return pushed === 1;
}
