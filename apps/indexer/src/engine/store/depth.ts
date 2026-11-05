import {
  type DepthChange,
  EMPTY_TICK_DEPTH,
  foldTickDepth,
  type TickDepth,
  tickPointsSchema,
  undoTickDepth,
} from '@invictus/data';
import { type DB, type DepthChangeRow, type PoolDepthRewind, type PoolDepthRow, readPoolDepths } from '@invictus/db';
import type { Insertable, Kysely } from 'kysely';
import { revisionOf } from '../indexing/revision.ts';

const depthOf = (row: PoolDepthRow | undefined): TickDepth =>
  row === undefined
    ? EMPTY_TICK_DEPTH
    : row.state === 'unavailable'
      ? { state: 'unavailable', reason: 'too-many-points' }
      : { state: 'exact', points: tickPointsSchema.parse(row.points) };

const changeOf = (row: DepthChangeRow): DepthChange => ({
  tickLower: row.tick_lower,
  tickUpper: row.tick_upper,
  liquidityDelta: BigInt(row.liquidity_delta),
});

const stored = (depth: TickDepth) =>
  depth.state === 'exact'
    ? {
        points: depth.points as { tick: number; net: string }[],
        state: 'exact' as const,
        reason: null,
        active_id: null,
      }
    : { points: [], state: 'unavailable' as const, reason: depth.reason, active_id: null };

const position = (row: DepthChangeRow): bigint => revisionOf(Number(row.block_number), row.event_index);

const byPool = (rows: readonly DepthChangeRow[]): Map<string, DepthChangeRow[]> => {
  const groups = new Map<string, DepthChangeRow[]>();
  for (const row of rows) {
    const pool = String(row.pool_id);
    const group = groups.get(pool);
    if (group === undefined) groups.set(pool, [row]);
    else group.push(row);
  }
  return groups;
};

/**
 * The distributions after the changes that were new: one read for every pool, one row per pool. The row carries the
 * latest change it holds, or the stored one when a late repair brought only older changes.
 */
export async function foldDepth(
  db: Kysely<DB>,
  inserted: readonly DepthChangeRow[],
): Promise<Insertable<DB['market.pool_depth']>[]> {
  const groups = byPool(inserted);
  const rows = new Map((await readPoolDepths(db, [...groups.keys()])).map((row) => [String(row.pool_id), row]));
  return [...groups].map(([pool, changes]) => {
    const current = rows.get(pool);
    const last = changes.reduce((a, b) => (position(a) > position(b) ? a : b));
    const revision = [position(last), BigInt(current?.revision ?? 0)].reduce((a, b) => (a > b ? a : b));
    return {
      pool_id: pool,
      grid: 'ticks',
      block_number: String(revision / 2n ** 32n),
      revision: revision.toString(),
      ...stored(foldTickDepth(depthOf(current), changes.map(changeOf))),
    };
  });
}

/**
 * The distributions before the changes that a reorg removed, set at the fork point. A pool with no row has nothing to
 * undo.
 */
export async function undoDepth(
  db: Kysely<DB>,
  removed: readonly DepthChangeRow[],
  fork: bigint,
): Promise<PoolDepthRewind[]> {
  const groups = byPool(removed);
  const rows = new Map((await readPoolDepths(db, [...groups.keys()])).map((row) => [String(row.pool_id), row]));
  return [...groups].flatMap(([pool, changes]) => {
    const current = rows.get(pool);
    if (current === undefined) return [];
    return [
      {
        pool_id: pool,
        block_number: fork.toString(),
        revision: revisionOf(Number(fork), 0).toString(),
        ...stored(undoTickDepth(depthOf(current), changes.map(changeOf))),
      },
    ];
  });
}
