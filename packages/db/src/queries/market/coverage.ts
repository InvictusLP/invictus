import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

/**
 * Where the indexer has seen one pool's swaps whole, up to `endsAt` (exclusive), at a resolution of `seconds` seconds.
 * The end may be before the start of the pool's coverage (a quiet batch): it then extends nothing and starts nothing.
 */
export type CoverageSpan = Readonly<{ poolId: string; resolution: string; seconds: number; endsAt: Date }>;

// Write path: the indexer records where it has seen every swap of a pool (source 'indexer', basis 'swap'). A pool and
// resolution has one such row, which only grows: a span extends it to the later end. With none, the row starts at the
// first bucket that began after the oldest swap stored for the pool (the bucket holding that swap may have begun
// before the pool was followed, and the history backfill owns it) and is written when that is before the span's end.
// Row-level security keeps the indexer to rows of its own source, and the table refuses overlap, so the history and
// provider rows of the worker never meet it. One statement per batch.
export const recordCoverage = async (db: Kysely<DB>, spans: readonly CoverageSpan[]): Promise<void> => {
  if (spans.length === 0) return;
  const input = JSON.stringify(
    spans.map((span) => ({
      pool_id: span.poolId,
      resolution: span.resolution,
      seconds: span.seconds,
      ends_at: span.endsAt,
    })),
  );
  await sql`
    WITH input AS (
      SELECT * FROM jsonb_to_recordset(${input}::jsonb)
        AS i(pool_id bigint, resolution text, seconds integer, ends_at timestamptz)),
    extended AS (
      UPDATE market.candle_coverage c SET ends_at = greatest(c.ends_at, i.ends_at)
      FROM input i
      WHERE c.pool_id = i.pool_id AND c.resolution = i.resolution AND c.basis = 'swap' AND c.source = 'indexer'
      RETURNING c.pool_id, c.resolution),
    starts AS (
      SELECT i.pool_id, i.resolution, i.ends_at,
        to_timestamp(ceil((extract(epoch FROM first.at) + 1) / i.seconds) * i.seconds) AS starts_at
      FROM input i
      CROSS JOIN LATERAL (SELECT min(block_time) AS at FROM market.swaps s WHERE s.pool_id = i.pool_id) first
      WHERE first.at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM extended e WHERE e.pool_id = i.pool_id AND e.resolution = i.resolution))
    INSERT INTO market.candle_coverage (pool_id, resolution, starts_at, ends_at, basis, source)
    SELECT pool_id, resolution, starts_at, ends_at, 'swap', 'indexer' FROM starts WHERE starts_at < ends_at`.execute(
    db,
  );
};
