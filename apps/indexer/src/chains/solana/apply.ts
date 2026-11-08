import { type DB, getCheckpoint, startCheckpoint, upsertPoolStates } from '@invictus/db';
import { base58, meteora } from '@invictus/protocols';
import { type Insertable, type Kysely, sql } from 'kysely';
import type { PoolDirectory } from '../../engine/store/flush.ts';
import type { Refusal } from './register.ts';
import type { SwapSource } from './source.ts';
import { poolState } from './state.ts';
import { writeSolanaSwaps } from './store.ts';
import type { RefusedSwap, SolanaPool } from './swaps.ts';
import type { AccountChange, TailRead } from './tail.ts';

/** A registered Solana pool as the indexer follows it. */
export type FollowedPool = SolanaPool &
  Readonly<{ poolId: string; decimals0: number | null; decimals1: number | null; binStep: number | null }>;

/** The variants this follows, by the slug of their `dex.variants` row. A constant-product pool needs its vaults followed too. */
const VARIANTS = new Map<string, SolanaPool['variant']>([
  ['dlmm', 'dlmm'],
  ['damm-v2', 'damm'],
  ['clmm', 'clmm'],
]);

type Row = {
  pool_id: string;
  pool_ref: string;
  variant: string;
  bin_step: number | null;
  decimals0: number | null;
  decimals1: number | null;
  token0: string | null;
};

/**
 * Registered supported pools, hottest first: one database query and ceil(DAMM pools / 100) account reads.
 * Reports unsupported or unreadable DAMM accounts before the caller selects the accounts to follow.
 */
export async function loadFollowedPools(
  db: Kysely<DB>,
  chainNo: number,
  options: Readonly<{ read: TailRead; refused: (refusal: Refusal) => void }>,
): Promise<readonly FollowedPool[]> {
  const { rows } = await sql<Row>`
    SELECT p.pool_id::text AS pool_id, encode(p.pool_ref, 'hex') AS pool_ref, v.slug AS variant, p.bin_step,
      t0.decimals AS decimals0, t1.decimals AS decimals1, encode(t0.address, 'hex') AS token0
    FROM market.pools p
    JOIN dex.variants v ON v.variant_id = p.variant_id
    JOIN asset.tokens t0 ON t0.token_id = p.token0_id
    JOIN asset.tokens t1 ON t1.token_id = p.token1_id
    WHERE p.chain_no = ${chainNo} AND v.slug = ANY(${[...VARIANTS.keys()]}::text[])
    ORDER BY p.pool_id DESC`.execute(db);
  const pools = rows.flatMap((row) => {
    const variant = VARIANTS.get(row.variant);
    if (variant === undefined || row.token0 === null) return [];
    return [
      {
        key: base58(Buffer.from(row.pool_ref, 'hex')),
        variant,
        token0: base58(Buffer.from(row.token0, 'hex')),
        poolId: row.pool_id,
        decimals0: row.decimals0,
        decimals1: row.decimals1,
        binStep: row.bin_step,
      },
    ];
  });
  // Check every DAMM candidate before the tail applies its hottest-first account cap.
  const damm = pools.filter((pool) => pool.variant === 'damm');
  const excluded = new Set<string>();
  for (let at = 0; at < damm.length; at += 100) {
    const batch = damm.slice(at, at + 100);
    const answer = await options.read(
      batch.map((pool) => pool.key),
      undefined,
    );
    if (answer.accounts.length !== batch.length) throw new Error('Incomplete DAMM account read');
    batch.forEach((pool, index) => {
      const account = answer.accounts[index];
      const decoded = account == null ? undefined : meteora.decodeDammPool(account, meteora.dammV2Program.address);
      const reason = !decoded?.ok
        ? 'undecodable'
        : decoded.pool.collectFeeMode === 2
          ? 'compounding-damm-v2'
          : undefined;
      if (reason !== undefined) {
        excluded.add(pool.key);
        options.refused({ pool: pool.key, reason });
      }
    });
  }
  return pools.filter((pool) => !excluded.has(pool.key));
}

export type ApplyDeps = Readonly<{
  db: Kysely<DB>;
  chainNo: number;
  pools: () => readonly FollowedPool[];
  source: SwapSource;
  now: () => number;
  /** What a poll could not store; nothing is dropped without this. */
  refused: (pool: string, swaps: readonly RefusedSwap[]) => void;
  /** A pool whose new swaps outran the pages read: a history read repairs it. */
  gap: (pool: string) => void;
}>;

/**
 * What a changed pool account causes: its latest state, and a read of its new swaps. A pool account changes only when
 * something happened to the pool, so swaps are read for the changed pools alone (calls grow with activity, not with the
 * number of pools followed). The state is one statement; each pool's swaps are one transaction with its checkpoint.
 * Applying the same changes again writes the same rows.
 */
export function createApply(deps: ApplyDeps) {
  const { db, chainNo, source } = deps;
  const revisions = new Map<string, { revision: bigint; cursor: string | undefined }>();

  async function checkpointOf(pool: string) {
    const held = revisions.get(pool);
    if (held !== undefined) return held;
    const key = { chainNo, dataset: 'swaps', scope: pool };
    await startCheckpoint(db, key);
    const row = await getCheckpoint(db, key);
    const hash = row?.cursor_hash;
    const loaded = { revision: BigInt(row?.revision ?? 0), cursor: hash ? base58(hash) : undefined };
    revisions.set(pool, loaded);
    return loaded;
  }

  return async function apply(changes: readonly AccountChange[]): Promise<void> {
    const byKey = new Map(deps.pools().map((pool) => [pool.key, pool]));
    const states: Insertable<DB['market.pool_state']>[] = [];
    const changed: FollowedPool[] = [];
    for (const change of changes) {
      const pool = byKey.get(change.key);
      if (pool === undefined || change.account === null) continue;
      const state = poolState({
        poolId: BigInt(pool.poolId),
        slot: change.slot,
        observedAt: new Date(deps.now()),
        pool: change.account,
      });
      if (!state.ok) throw new Error(`pool ${pool.key}: ${state.reason}`);
      states.push(state.row);
      changed.push(pool);
    }
    await upsertPoolStates(db, states);
    const directory: PoolDirectory = new Map(
      deps
        .pools()
        .map((pool) => [
          pool.key,
          { poolId: pool.poolId, decimals0: pool.decimals0, decimals1: pool.decimals1, binStep: pool.binStep },
        ]),
    );
    for (const pool of changed) {
      const held = await checkpointOf(pool.key);
      const polled = await source(pool, held.cursor);
      if (polled.refused.length > 0) deps.refused(pool.key, polled.refused);
      if (polled.gap) deps.gap(pool.key);
      if (polled.swaps.length === 0 || polled.cursor === undefined) continue;
      await writeSolanaSwaps({
        db,
        chainNo,
        pool: pool.key,
        expect: held.revision,
        cursor: polled.cursor,
        swaps: polled.swaps,
        directory,
      });
      revisions.set(pool.key, { revision: held.revision + 1n, cursor: polled.cursor });
    }
  };
}
