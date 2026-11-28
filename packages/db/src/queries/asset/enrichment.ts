import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** A stored token found by its chain and address bytes. */
export type EnrichTarget = Readonly<{ token_id: string; vm: 'evm' | 'svm' }>;

// Read path: asset.tokens by its unique key (chain_no, address), the chain by its unique caip2. One query.
export const readTokenByAddress = async (
  db: Kysely<DB>,
  caip2: string,
  addressHex: string,
): Promise<EnrichTarget | undefined> => {
  const { rows } = await sql<EnrichTarget>`
    SELECT t.token_id::text AS token_id, c.vm
    FROM asset.tokens t
    JOIN network.chains c USING (chain_no)
    WHERE c.caip2 = ${caip2} AND t.address = decode(${addressHex}, 'hex')`.execute(db);
  return rows[0];
};

export type TokenEnrichment = Readonly<{
  tokenId: string;
  /** What each declarer said about the token: its untrusted text, kept as the declarer's own row. */
  declared: readonly Readonly<{ source: string; extra: object; fetchedAt: Date }>[];
  /** The token's own creation time, when a provider gave it; it never replaces one already stored. */
  createdOnChainAt: Date | null;
}>;

// Write path: one asset.metadata row per token and source, replaced by a newer read only, and the token's age filled
// only while it is unknown. A retry or a replay writes the same rows, in one transaction.
export const writeTokenEnrichment = async (db: Kysely<DB>, enrichment: TokenEnrichment): Promise<void> => {
  await db.transaction().execute(async (trx) => {
    for (const row of enrichment.declared) {
      await sql`
        INSERT INTO asset.metadata (token_id, source, extra, fetched_at)
        VALUES (${enrichment.tokenId}::bigint, ${row.source}, ${JSON.stringify(row.extra)}::jsonb, ${row.fetchedAt})
        ON CONFLICT (token_id, source) DO UPDATE SET extra = excluded.extra, fetched_at = excluded.fetched_at
        WHERE asset.metadata.fetched_at <= excluded.fetched_at`.execute(trx);
    }
    if (enrichment.createdOnChainAt !== null)
      await sql`
        UPDATE asset.tokens SET created_on_chain_at = ${enrichment.createdOnChainAt}
        WHERE token_id = ${enrichment.tokenId}::bigint AND created_on_chain_at IS NULL`.execute(trx);
  });
};
