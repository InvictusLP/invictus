import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** An ERC-20 token of a chain whose decimals are not stored yet. */
export type TokenWithoutDecimals = Readonly<{ token_id: string; address: string }>;

// Read path: the partial index tokens_without_decimals_idx, from the cursor on, one query per page.
export const readTokensWithoutDecimals = async (
  db: Kysely<DB>,
  caip2: string,
  afterTokenId: string,
  limit: number,
): Promise<TokenWithoutDecimals[]> => {
  const { rows } = await sql<TokenWithoutDecimals>`
    SELECT t.token_id::text AS token_id, encode(t.address, 'hex') AS address
    FROM asset.tokens t
    WHERE t.chain_no = (SELECT chain_no FROM network.chains WHERE caip2 = ${caip2})
      AND t.standard = 'erc20' AND t.decimals IS NULL AND t.token_id > ${afterTokenId}::bigint
    ORDER BY t.token_id
    LIMIT ${limit}`.execute(db);
  return rows;
};

/** What a token's own contract answered; a figure the contract did not give is null. */
export type TokenFacts = Readonly<{ tokenId: string; decimals: number; symbol: string | null; name: string | null }>;

// Write path: one statement for the page. A token's decimals are set once (a token already holding them is left as it
// is, so a retry or a second process writes the same rows); a symbol or name fills an empty field only.
export const writeTokenFacts = async (db: Kysely<DB>, facts: readonly TokenFacts[]): Promise<number> => {
  if (facts.length === 0) return 0;
  const result = await sql`
    UPDATE asset.tokens t
    SET decimals = v.decimals, symbol = COALESCE(t.symbol, v.symbol), name = COALESCE(t.name, v.name)
    FROM unnest(${facts.map((f) => f.tokenId)}::bigint[], ${facts.map((f) => f.decimals)}::smallint[],
                ${facts.map((f) => f.symbol)}::text[], ${facts.map((f) => f.name)}::text[])
      AS v(token_id, decimals, symbol, name)
    WHERE t.token_id = v.token_id AND t.decimals IS NULL`.execute(db);
  return Number(result.numAffectedRows ?? 0n);
};
