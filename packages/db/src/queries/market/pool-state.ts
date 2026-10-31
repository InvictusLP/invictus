import { type Insertable, type Kysely, sql } from 'kysely';
import type { DB, PoolState } from '../../schema.ts';
import { toRecords } from '../records.ts';

// Write path: the indexer upserts the latest state of each pool a batch touched, by the primary key (pool_id). A state
// with a revision at or below the stored one loses, so a replayed or reordered batch never moves a pool backwards.
// The caller sends one state per pool: a statement cannot update one row twice.
export const upsertPoolStates = async (db: Kysely<DB>, rows: readonly Insertable<PoolState>[]): Promise<void> => {
  if (rows.length === 0) return;
  await sql`
    INSERT INTO market.pool_state (pool_id, block_number, block_time, reserve0, reserve1, sqrt_price, tick, liquidity,
      active_bin_id, fee_ppb, extra, revision)
    SELECT pool_id, block_number, block_time, reserve0, reserve1, sqrt_price, tick, liquidity, active_bin_id, fee_ppb,
      coalesce(extra, '{}'), coalesce(revision, 0)
    FROM jsonb_populate_recordset(NULL::market.pool_state, ${toRecords(rows)}::jsonb)
    ON CONFLICT (pool_id) DO UPDATE SET block_number = excluded.block_number, block_time = excluded.block_time,
      reserve0 = excluded.reserve0, reserve1 = excluded.reserve1, sqrt_price = excluded.sqrt_price,
      tick = excluded.tick, liquidity = excluded.liquidity, active_bin_id = excluded.active_bin_id,
      fee_ppb = excluded.fee_ppb, extra = excluded.extra, revision = excluded.revision
    WHERE market.pool_state.revision < excluded.revision`.execute(db);
};
