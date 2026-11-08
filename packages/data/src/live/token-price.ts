import type { Measured } from '@invictus/contracts';
import { type InvictusEnv, tokenPriceKey, topicChannel } from '@invictus/contracts/internal';
import { type LiveCall, type LivePort, PipelineError } from './port.ts';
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

/** A failed publication retains the tokens confirmed pushed before the failure, in input order. */
export class TokenPricesPublishError extends Error {
  readonly pushed: readonly string[];

  constructor(cause: unknown, pushed: readonly string[]) {
    super('Token price publication failed', { cause });
    this.pushed = pushed;
    this.name = 'TokenPricesPublishError';
  }
}

/**
 * `publishTokenPrice` for many tokens at one revision, `batch` of them per round trip, each token as alone: a retry
 * of the batch pushes only the prices that still differ. Returns the tokens whose price was pushed, in input order.
 * On failure, throws TokenPricesPublishError with confirmed pushes from earlier chunks and the failing chunk.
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
    const calls = chunk.map(([token, price]) => priceCall(env, token, rev, price));
    try {
      const answers = await port.pipeline(calls);
      chunk.forEach(([token], i) => {
        if (answers[i] === 1) pushed.push(token);
      });
    } catch (error) {
      if (error instanceof PipelineError) {
        chunk.forEach(([token], i) => {
          const answer = error.answers[i];
          if (answer?.[0] === null && answer[1] === 1) pushed.push(token);
        });
      }
      throw new TokenPricesPublishError(error, pushed);
    }
  }
  return pushed;
}
