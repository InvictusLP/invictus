import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import { emptyDraft, type PoolDraft } from '../define.ts';
import type { PoolDirectory } from './flush.ts';

type Row = {
  pool_id: string;
  sqrt_price: string | null;
  tick: number | null;
  active_bin_id: number | null;
  liquidity: string | null;
  reserve0: string | null;
  reserve1: string | null;
  fee_ppb: string | null;
  extra: Record<string, unknown>;
};

const bigintOf = (value: string | null): bigint | null => (value === null ? null : BigInt(value));

/**
 * The stored state of the directory's pools as drafts for the handlers, by the pool key the handlers use. A pool with
 * no state row yet has an empty draft: its price, tick and liquidity are unknown, not zero. One query however many
 * pools; pass `only` to read the pools of some keys.
 */
export async function loadDrafts(
  db: Kysely<DB>,
  directory: PoolDirectory,
  only: Iterable<string> = directory.keys(),
): Promise<Map<string, PoolDraft>> {
  const keys = [...only].filter((key) => directory.has(key));
  const byId = new Map(keys.map((key) => [(directory.get(key) as { poolId: string }).poolId, key]));
  const drafts = new Map<string, PoolDraft>(
    keys.map((key) => [key, { ...emptyDraft(), binStep: directory.get(key)?.binStep ?? null }]),
  );
  if (byId.size === 0) return drafts;
  const { rows } = await sql<Row>`
    SELECT pool_id::text AS pool_id, sqrt_price::text AS sqrt_price, tick, active_bin_id, liquidity::text AS liquidity,
      reserve0::text AS reserve0, reserve1::text AS reserve1, fee_ppb::text AS fee_ppb, extra
    FROM market.pool_state WHERE pool_id = ANY(${[...byId.keys()]}::bigint[])`.execute(db);
  for (const row of rows) {
    const key = byId.get(row.pool_id) as string;
    drafts.set(key, {
      sqrtPrice: bigintOf(row.sqrt_price),
      tick: row.tick,
      liquidity: bigintOf(row.liquidity),
      reserve0: bigintOf(row.reserve0),
      reserve1: bigintOf(row.reserve1),
      activeBinId: row.active_bin_id,
      binStep: directory.get(key)?.binStep ?? null,
      feePpb: bigintOf(row.fee_ppb),
      extra: row.extra,
    });
  }
  return drafts;
}
