import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';

/** One token moved by one event of a position, as the ledger holds it: positive into the position, negative out. */
export type BackfillMove = Readonly<{
  kind: 'open' | 'add' | 'remove' | 'claim';
  tokenId: string;
  amount: bigint;
  /** USD at the event's block as decimal text; null when it could not be valued, never zero. */
  valueUsd: string | null;
  valueState: 'exact' | 'stale' | 'unavailable';
  blockNumber: bigint;
  txHash: Uint8Array;
  eventIndex: number;
  occurredAt: Date;
}>;

/** A wallet's time with one position, and what moved while it held it. */
export type BackfillHolding = Readonly<{
  positionId: string;
  openedAt: Date;
  /** Where the wallet sent the position on; null while it still holds it. */
  closedAt: Date | null;
  /** An amount of it could not be valued in full. */
  partial: boolean;
  moves: readonly BackfillMove[];
}>;

// Write path: the worker's wallet backfill. In one transaction
// 1. stores each holding by (principal, position, opened_at); a holding stored open that the logs show closed is closed,
//    one stored closed stays so, and its revision rises only when it changes,
// 2. appends each move to the ledger by its unique key (holding, kind, token, transaction, event), so a repeated
//    backfill adds nothing and an append-only row is never rewritten.
// A wallet with no holdings writes nothing. Running it again writes the same rows.
export const writeBackfill = async (
  db: Kysely<DB>,
  write: Readonly<{
    principalId: string;
    walletId: string;
    chainNo: number;
    holdings: readonly BackfillHolding[];
  }>,
): Promise<{ holdings: number; moves: number }> => {
  const { principalId, walletId, chainNo, holdings } = write;
  if (holdings.length === 0) return { holdings: 0, moves: 0 };
  await db.transaction().execute(async (trx) => {
    await sql`
      INSERT INTO portfolio.holdings (principal_id, wallet_id, position_id, status, opened_at, closed_at, partial)
      SELECT ${principalId}, ${walletId}, h.position_id, CASE WHEN h.closed_at IS NULL THEN 'open' ELSE 'closed' END,
             h.opened_at, h.closed_at, h.partial
      FROM jsonb_to_recordset(${toRecords(
        holdings.map((h) => ({
          position_id: h.positionId,
          opened_at: h.openedAt.toISOString(),
          closed_at: h.closedAt?.toISOString() ?? null,
          partial: h.partial,
        })),
      )}::jsonb) AS h(position_id bigint, opened_at timestamptz, closed_at timestamptz, partial boolean)
      ON CONFLICT (principal_id, position_id, opened_at) DO UPDATE
        SET status = 'closed', closed_at = EXCLUDED.closed_at, revision = portfolio.holdings.revision + 1
        WHERE portfolio.holdings.status = 'open' AND EXCLUDED.status = 'closed'`.execute(trx);
    const moves = holdings.flatMap((h) =>
      h.moves.map((move) => ({
        position_id: h.positionId,
        opened_at: h.openedAt.toISOString(),
        kind: move.kind,
        token_id: move.tokenId,
        amount: move.amount.toString(),
        value_usd: move.valueUsd,
        value_state: move.valueState,
        block_number: move.blockNumber.toString(),
        tx_hash: `\\x${Buffer.from(move.txHash).toString('hex')}`,
        event_index: move.eventIndex,
        occurred_at: move.occurredAt.toISOString(),
      })),
    );
    if (moves.length > 0)
      await sql`
        INSERT INTO portfolio.ledger (principal_id, holding_id, kind, token_id, amount, value_usd, value_state, chain_no,
                                      block_number, tx_hash, event_index, occurred_at)
        SELECT ${principalId}, h.id, m.kind, m.token_id, m.amount, m.value_usd, m.value_state, ${chainNo},
               m.block_number, m.tx_hash::bytea, m.event_index, m.occurred_at
        FROM jsonb_to_recordset(${JSON.stringify(moves)}::jsonb) AS m(position_id bigint, opened_at timestamptz,
          kind text, token_id bigint, amount numeric, value_usd numeric, value_state text, block_number bigint,
          tx_hash text, event_index int, occurred_at timestamptz)
        JOIN portfolio.holdings h ON h.principal_id = ${principalId} AND h.position_id = m.position_id
          AND h.opened_at = m.opened_at
        ON CONFLICT (holding_id, kind, token_id, tx_hash, event_index) WHERE tx_hash IS NOT NULL DO NOTHING`.execute(
        trx,
      );
  });
  return { holdings: holdings.length, moves: holdings.reduce((sum, h) => sum + h.moves.length, 0) };
};
