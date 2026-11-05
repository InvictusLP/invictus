import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/** A token a provider is to read: where it lives and its address as hex bytes. */
export type RiskTarget = Readonly<{
  token_id: string;
  caip2: string;
  vm: 'evm' | 'svm';
  address: string;
  /** Failed attempts so far in the current round of retries. */
  attempts: number;
}>;

// Read path: the worker's provider pass takes the tokens of the chains a provider is asked about that have no row from
// that source, then the stalest rows and the ones whose retry is due, by the primary key of asset.risks (token_id, source).
// On a chain listed in `after`, the source is a fallback: a token is due only once the named source has settled on
// "unknown" for it (read, no retry pending). One query per pass.
export const readRiskTargets = async (
  db: Kysely<DB>,
  query: {
    source: string;
    caip2: readonly string[];
    /** Chain (CAIP-2) to the source this one follows there. */
    after?: Readonly<Record<string, string>>;
    olderThan: Date;
    now: Date;
    limit: number;
  },
): Promise<RiskTarget[]> => {
  if (query.caip2.length === 0) return [];
  const { rows } = await sql<RiskTarget>`
    SELECT t.token_id::text AS token_id, c.caip2, c.vm, encode(t.address, 'hex') AS address,
      coalesce(r.attempts, 0)::int AS attempts
    FROM asset.tokens t
    JOIN network.chains c USING (chain_no)
    LEFT JOIN asset.risks r ON r.token_id = t.token_id AND r.source = ${query.source}
    LEFT JOIN asset.risks o ON o.token_id = t.token_id AND o.source = (${JSON.stringify(query.after ?? {})}::jsonb ->> c.caip2)
    WHERE t.address IS NOT NULL AND c.caip2 = ANY(${query.caip2}::text[])
      AND (${JSON.stringify(query.after ?? {})}::jsonb ->> c.caip2 IS NULL
        OR (o.verdict = 'unknown' AND o.retry_at IS NULL))
      AND (r.checked_at IS NULL
        OR (r.retry_at IS NULL AND r.checked_at < ${query.olderThan})
        OR r.retry_at <= ${query.now})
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
  /** Failed attempts, and when the next is due; null once the token is read or its attempts ran out. */
  attempts: number;
  retryAt: Date | null;
}>;

// Write path: one row per token and source, replaced by a newer check only; a retry or a replay writes the same row.
export const upsertRisks = async (db: Kysely<DB>, rows: readonly RiskRow[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO asset.risks (token_id, source, verdict, buy_tax_bps, sell_tax_bps, findings, checked_at,
      attempts, retry_at)
    SELECT token_id::bigint, source, verdict, buy_tax_bps, sell_tax_bps, findings, checked_at, attempts, retry_at
    FROM jsonb_to_recordset(${JSON.stringify(
      rows.map((r) => ({
        token_id: r.tokenId,
        source: r.source,
        verdict: r.verdict,
        buy_tax_bps: r.buyTaxBps,
        sell_tax_bps: r.sellTaxBps,
        findings: r.findings,
        checked_at: r.checkedAt.toISOString(),
        attempts: r.attempts,
        retry_at: r.retryAt?.toISOString() ?? null,
      })),
    )}::jsonb) AS x(token_id text, source text, verdict text, buy_tax_bps integer, sell_tax_bps integer,
      findings jsonb, checked_at timestamptz, attempts smallint, retry_at timestamptz)
    ON CONFLICT (token_id, source) DO UPDATE SET verdict = excluded.verdict, buy_tax_bps = excluded.buy_tax_bps,
      sell_tax_bps = excluded.sell_tax_bps, findings = excluded.findings, checked_at = excluded.checked_at,
      attempts = excluded.attempts, retry_at = excluded.retry_at
    WHERE asset.risks.checked_at <= excluded.checked_at`.execute(db);
};
