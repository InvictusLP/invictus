import type { Member, MemberResult } from '@invictus/chains';
import type { TokenFacts, TokenWithoutDecimals } from '@invictus/db';
import { callsOf, factsOf, MEMBERS_PER_TOKEN } from './erc20.ts';

export type TokenMetadataSettings = Readonly<{
  /** Tokens read per pass. */
  batch: number;
  /** A token that gave no decimals this many times is left until the process restarts. */
  max_attempts: number;
  /** The most members one Multicall carries. */
  max_members: number;
}>;

export type TokenMetadataDeps = Readonly<{
  chain: string;
  settings: TokenMetadataSettings;
  /** Where the pass resumes; a pass that finds nothing starts over from the first token. */
  cursor: string;
  /** How many times each token has failed to answer, kept by the caller across passes. */
  failures: Map<string, number>;
  next: (after: string, limit: number) => Promise<TokenWithoutDecimals[]>;
  read: (members: readonly Member[]) => Promise<readonly MemberResult[]>;
  write: (facts: readonly TokenFacts[]) => Promise<number>;
}>;

export type TokenMetadataReport = Readonly<{
  chain: string;
  taken: number;
  stored: number;
  unreadable: number;
  cursor: string;
}>;

/**
 * One pass over a chain: takes the next tokens without decimals after the cursor, reads their decimals, symbol and name
 * in as few Multicalls as the limit allows, and stores each token that answered. A token that did not answer is counted
 * and tried again on a later cycle, until it has failed `max_attempts` times. O(batch) calls and one write per pass.
 */
export async function readTokenMetadataOnce(deps: TokenMetadataDeps): Promise<TokenMetadataReport> {
  const { chain, settings, failures } = deps;
  const found = await deps.next(deps.cursor, settings.batch);
  const page = found.filter((token) => (failures.get(token.token_id) ?? 0) < settings.max_attempts);
  const perCall = Math.max(1, Math.floor(settings.max_members / MEMBERS_PER_TOKEN));
  const facts: TokenFacts[] = [];
  let unreadable = 0;
  for (let from = 0; from < page.length; from += perCall) {
    const chunk = page.slice(from, from + perCall);
    const results = await deps.read(chunk.flatMap((token) => callsOf(token.address)));
    chunk.forEach((token, at) => {
      const own = factsOf([results[at * 3], results[at * 3 + 1], results[at * 3 + 2]]);
      if (own === undefined) {
        failures.set(token.token_id, (failures.get(token.token_id) ?? 0) + 1);
        unreadable++;
      } else facts.push({ tokenId: token.token_id, ...own });
    });
  }
  const stored = await deps.write(facts);
  return { chain, taken: page.length, stored, unreadable, cursor: found.at(-1)?.token_id ?? '0' };
}
