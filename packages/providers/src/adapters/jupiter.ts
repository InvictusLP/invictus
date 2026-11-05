import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';

const BASE = 'https://lite-api.jup.ag/tokens/v2/search';
const MAX_TOKENS = 20;

const token = z.object({
  id: z.string().max(100),
  launchpad: z.string().min(1).max(80).optional(),
  createdAt: z.iso.datetime().optional(),
  firstPool: z.object({ createdAt: z.iso.datetime() }).optional(),
});
const answer = z.array(token).max(MAX_TOKENS);

/** What Jupiter knows of a Solana token: when it was created (Unix seconds) and the launchpad it came from. */
export type JupiterToken = { createdAt?: number; launchpad?: string };

/**
 * Jupiter's token search for one mint. The token is the entry whose id is the mint, exactly: a search also returns
 * lookalikes. The creation time is the token's own, else its first pool's; a figure it does not give is left out.
 */
export const jupiterToken = async (deps: Deps, mint: string): Promise<Answered<JupiterToken>> => {
  const fetched = await callJson(deps, `${BASE}?query=${encodeURIComponent(mint)}`, answer);
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const found = fetched.body.find((t) => t.id === mint);
  if (found === undefined) return { reading: { unavailable: 'token not known to the provider' }, cost: 1 };
  const created = found.createdAt ?? found.firstPool?.createdAt;
  const value: JupiterToken = {
    ...(created === undefined ? {} : { createdAt: Math.floor(Date.parse(created) / 1000) }),
    ...(found.launchpad === undefined ? {} : { launchpad: found.launchpad }),
  };
  if (Object.keys(value).length === 0)
    return { reading: { unavailable: 'provider has no figure for the token' }, cost: 1 };
  return { reading: { value, source: 'jupiter', observedAt: deps.now() }, cost: 1 };
};
