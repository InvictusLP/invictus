import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** A token a provider is to read: where it lives and its address as hex bytes. */
export type RiskTarget = Readonly<{ token_id: string; caip2: string; vm: 'evm' | 'svm'; address: string }>;

// Read path: the worker's provider pass takes the tokens of the chains a provider is asked about that have no row from
// that source, then the stalest rows, by the primary key of asset.risks (token_id, source). One query per pass.
export const readRiskTargets = async (
  db: Kysely<DB>,
  query: { source: string; caip2: readonly string[]; olderThan: Date; limit: number },
): Promise<RiskTarget[]> => {
  if (query.caip2.length === 0) return [];
  const { rows } = await sql<RiskTarget>`
    SELECT t.token_id::text AS token_id, c.caip2, c.vm, encode(t.address, 'hex') AS address
    FROM asset.tokens t
    JOIN network.chains c USING (chain_no)
    LEFT JOIN asset.risks r ON r.token_id = t.token_id AND r.source = ${query.source}
    WHERE t.address IS NOT NULL AND c.caip2 = ANY(${query.caip2}::text[])
      AND (r.checked_at IS NULL OR r.checked_at < ${query.olderThan})
    ORDER BY r.checked_at NULLS FIRST, t.token_id
    LIMIT ${query.limit}`.execute(db);
  return rows;
};

export type RiskRow = Readonly<{
  tokenId: string;
  source: string;
  verdict: 'ok' | 'warn' | 'blocked' | 'unknown';
  buyTaxBps: number | null;
  sellTaxBps: number | null;
  findings: object;
  checkedAt: Date;
}>;

// Write path: one row per token and source, replaced by a newer check only; a retry or a replay writes the same row.
export const upsertRisks = async (db: Kysely<DB>, rows: readonly RiskRow[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO asset.risks (token_id, source, verdict, buy_tax_bps, sell_tax_bps, findings, checked_at)
    SELECT token_id::bigint, source, verdict, buy_tax_bps, sell_tax_bps, findings, checked_at
    FROM jsonb_to_recordset(${JSON.stringify(
      rows.map((r) => ({
        token_id: r.tokenId,
        source: r.source,
        verdict: r.verdict,
        buy_tax_bps: r.buyTaxBps,
        sell_tax_bps: r.sellTaxBps,
        findings: r.findings,
        checked_at: r.checkedAt.toISOString(),
      })),
    )}::jsonb) AS x(token_id text, source text, verdict text, buy_tax_bps integer, sell_tax_bps integer,
      findings jsonb, checked_at timestamptz)
    ON CONFLICT (token_id, source) DO UPDATE SET verdict = excluded.verdict, buy_tax_bps = excluded.buy_tax_bps,
      sell_tax_bps = excluded.sell_tax_bps, findings = excluded.findings, checked_at = excluded.checked_at
    WHERE asset.risks.checked_at <= excluded.checked_at`.execute(db);
};
