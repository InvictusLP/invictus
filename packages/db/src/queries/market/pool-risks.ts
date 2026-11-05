import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** A pool a provider is to read: where it lives and its reference (address or id) as hex bytes. */
export type PoolRiskTarget = Readonly<{
  pool_id: string;
  caip2: string;
  vm: 'evm' | 'svm';
  pool_ref: string;
}>;

// Read path: the worker's pool pass takes the pools of the chains asked about that have no row from the source, then
// the stalest, by the primary key of market.pool_risks (pool_id). Pools that are quarantined or disabled are not read.
export const readPoolRiskTargets = async (
  db: Kysely<DB>,
  query: { source: string; caip2: readonly string[]; olderThan: Date; limit: number },
): Promise<PoolRiskTarget[]> => {
  if (query.caip2.length === 0) return [];
  const { rows } = await sql<PoolRiskTarget>`
    SELECT p.pool_id::text AS pool_id, c.caip2, c.vm, encode(p.pool_ref, 'hex') AS pool_ref
    FROM market.pools p
    JOIN network.chains c USING (chain_no)
    LEFT JOIN market.pool_risks r ON r.pool_id = p.pool_id AND r.source = ${query.source}
    WHERE p.status IN ('discovered', 'verified') AND c.caip2 = ANY(${query.caip2}::text[])
      AND (r.checked_at IS NULL OR r.checked_at < ${query.olderThan})
    ORDER BY r.checked_at NULLS FIRST, p.pool_id
    LIMIT ${query.limit}`.execute(db);
  return rows;
};

export type PoolRiskRow = Readonly<{
  poolId: string;
  source: string;
  /** Percent as decimal text; null when the provider reports none, with the reason in `findings`. */
  lockedLiquidityPct: string | null;
  findings: object;
  checkedAt: Date;
}>;

// Write path: one row per pool, replaced by a newer check only; a retry or a replay writes the same row. A check whose
// findings say `transient` (the read failed and will be asked again) keeps the figure measured before.
export const upsertPoolRisks = async (db: Kysely<DB>, rows: readonly PoolRiskRow[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO market.pool_risks (pool_id, source, locked_liquidity_pct, findings, checked_at)
    SELECT pool_id::bigint, source, locked_liquidity_pct, findings, checked_at
    FROM jsonb_to_recordset(${JSON.stringify(
      rows.map((r) => ({
        pool_id: r.poolId,
        source: r.source,
        locked_liquidity_pct: r.lockedLiquidityPct,
        findings: r.findings,
        checked_at: r.checkedAt.toISOString(),
      })),
    )}::jsonb) AS x(pool_id text, source text, locked_liquidity_pct numeric, findings jsonb, checked_at timestamptz)
    ON CONFLICT (pool_id) DO UPDATE SET source = excluded.source,
      locked_liquidity_pct = CASE WHEN excluded.findings @> '{"transient": true}'
        THEN market.pool_risks.locked_liquidity_pct ELSE excluded.locked_liquidity_pct END, findings = excluded.findings,
      checked_at = excluded.checked_at
    WHERE market.pool_risks.checked_at <= excluded.checked_at`.execute(db);
};
