import type { TokenMetadata } from '@invictus/chains';
import type { TokenFacts, TokenWithoutDecimals } from '@invictus/db';

/** The widest decimals the column holds; a token claiming more is read as giving none. */
const DECIMALS_MAX = 36;

export type TokenMetadataSettings = Readonly<{
  /** Tokens read per pass. */
  batch: number;
  /** A token that gave no decimals this many times is left until the process restarts. */
  max_attempts: number;
}>;

export type TokenMetadataDeps = Readonly<{
  chain: string;
  settings: TokenMetadataSettings;
  /** Where the pass resumes; a pass that finds nothing starts over from the first token. */
  cursor: string;
  /** How many times each token has failed to answer, kept by the caller across passes. */
  failures: Map<string, number>;
  next: (after: string, limit: number) => Promise<TokenWithoutDecimals[]>;
  /** Reads the tokens' own contracts, in the order given, in as few calls as the Multicall limits allow. */
  read: (addresses: readonly `0x${string}`[]) => Promise<TokenMetadata[]>;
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
 * in as few Multicalls as the limit allows (`readTokenMetadata`), and stores each token that answered. A token that did not answer is counted
 * and tried again on a later cycle, until it has failed `max_attempts` times. O(batch) calls and one write per pass.
 */
export async function readTokenMetadataOnce(deps: TokenMetadataDeps): Promise<TokenMetadataReport> {
  const { chain, settings, failures } = deps;
  const found = await deps.next(deps.cursor, settings.batch);
  const page = found.filter((token) => (failures.get(token.token_id) ?? 0) < settings.max_attempts);
  const facts: TokenFacts[] = [];
  let unreadable = 0;
  const answers = page.length === 0 ? [] : await deps.read(page.map((token) => `0x${token.address}` as const));
  page.forEach((token, at) => {
    const own = answers[at];
    if (own?.decimals === undefined || own.decimals > DECIMALS_MAX) {
      failures.set(token.token_id, (failures.get(token.token_id) ?? 0) + 1);
      unreadable++;
    } else
      facts.push({
        tokenId: token.token_id,
        decimals: own.decimals,
        symbol: own.symbol ?? null,
        name: own.name ?? null,
      });
  });
  const stored = await deps.write(facts);
  return { chain, taken: page.length, stored, unreadable, cursor: found.at(-1)?.token_id ?? '0' };
}
