import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';

const BASE = 'https://lite-api.jup.ag/tokens/v2/search';
const MAX_TOKENS = 20;

const token = z.object({
  id: z.string().max(100),
  // Both are nullable in the provider's answer; null is read as absent.
  launchpad: z.string().min(1).max(80).nullish(),
  createdAt: z.iso.datetime({ offset: true }).nullish(),
});
const answer = z.array(token).max(MAX_TOKENS);

/** What Jupiter knows of a Solana token: when it was created (Unix seconds) and the launchpad it came from. */
export type JupiterToken = { createdAt?: number; launchpad?: string };

/**
 * Jupiter's token search for one mint. The token is the entry whose id is the mint, exactly: a search also returns
 * lookalikes. The creation time is the token's own: a pool's creation time is never reported as the token's. A figure it
 * does not give is left out.
 */
export const jupiterToken = async (deps: Deps, mint: string): Promise<Answered<JupiterToken>> => {
  const fetched = await callJson(deps, `${BASE}?query=${encodeURIComponent(mint)}`, answer);
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const found = fetched.body.find((t) => t.id === mint);
  if (found === undefined) return { reading: { unavailable: 'token not known to the provider' }, cost: 1 };
  const value: JupiterToken = {
    ...(found.createdAt == null ? {} : { createdAt: Math.floor(Date.parse(found.createdAt) / 1000) }),
    ...(found.launchpad == null ? {} : { launchpad: found.launchpad }),
  };
  if (Object.keys(value).length === 0)
    return { reading: { unavailable: 'provider has no figure for the token' }, cost: 1 };
  return { reading: { value, source: 'jupiter', observedAt: deps.now() }, cost: 1 };
};
