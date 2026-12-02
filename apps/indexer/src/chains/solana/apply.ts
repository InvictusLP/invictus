import type { SolanaAccount } from '@invictus/chains';
import { type DB, getCheckpoint, startCheckpoint, upsertPoolStates } from '@invictus/db';
import { base58, raydium } from '@invictus/protocols';
import { type Insertable, type Kysely, sql } from 'kysely';
import type { Clock } from '../../engine/runtime/supervisor.ts';
import type { PoolDirectory } from '../../engine/store/flush.ts';
import type { DepthTarget } from './depth.ts';
import type { SwapSource } from './source.ts';
import { poolState } from './state.ts';
import { writeSolanaSwaps } from './store.ts';
import type { RefusedSwap, SolanaPool } from './swaps.ts';
import type { AccountChange } from './tail.ts';

/** A registered Solana pool as the indexer follows it. */
export type FollowedPool = SolanaPool &
  Readonly<{ poolId: string; decimals0: number | null; decimals1: number | null; binStep: number | null }>;

/** The variants this follows, by the slug of their `dex.variants` row. A constant-product pool needs its vaults followed too. */
const VARIANTS = new Map<string, SolanaPool['variant']>([
  ['dlmm', 'dlmm'],
  ['damm-v2', 'damm'],
  ['clmm', 'clmm'],
  ['cpmm', 'cpmm'],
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

/** The registered pools of the chain whose variant is followed, hottest (most recently created) first. One query. */
export async function loadFollowedPools(db: Kysely<DB>, chainNo: number): Promise<readonly FollowedPool[]> {
  const { rows } = await sql<Row>`
    SELECT p.pool_id::text AS pool_id, encode(p.pool_ref, 'hex') AS pool_ref, v.slug AS variant, p.bin_step,
      t0.decimals AS decimals0, t1.decimals AS decimals1, encode(t0.address, 'hex') AS token0
    FROM market.pools p
    JOIN dex.variants v ON v.variant_id = p.variant_id
    JOIN asset.tokens t0 ON t0.token_id = p.token0_id
    JOIN asset.tokens t1 ON t1.token_id = p.token1_id
    WHERE p.chain_no = ${chainNo} AND v.slug = ANY(${[...VARIANTS.keys()]}::text[])
    ORDER BY p.pool_id DESC`.execute(db);
  return rows.flatMap((row) => {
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
}

/** `getMultipleAccounts` answers at most this many keys. */
const READ_BATCH = 100;

export type ApplyDeps = Readonly<{
  db: Kysely<DB>;
  chainNo: number;
  pools: () => readonly FollowedPool[];
  source: SwapSource;
  /** Reads accounts in one call; a constant-product pool's vaults and config are read when its account changed. */
  read: (keys: readonly string[]) => Promise<readonly (SolanaAccount | null)[]>;
  /** Stores the depth of changed CLMM and DLMM pools; its failure is reported, never allowed to stop the state and swaps. */
  depth?: (targets: readonly DepthTarget[]) => Promise<void>;
  /** A depth refresh that threw. */
  depthFailed?: (error: unknown) => void;
  now: () => number;
  retry?: Readonly<{
    clock: Clock;
    settings: () => Readonly<{ swapAttempts: number; swapRetryMs: number }>;
    exhausted: (pool: string, attempts: number) => void;
  }>;
  /** What a poll could not store; nothing is dropped without this. */
  refused: (pool: string, swaps: readonly RefusedSwap[]) => void;
  /** A pool whose signatures scan did not reach its saved cursor in order. */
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

  /**
   * For each changed constant-product pool, its vaults and the fee shares of its config: one read for all of them
   * (the configs are few, so the keys are deduplicated). A pool whose accounts cannot be read or decoded is absent,
   * and its state then fails with its reason.
   */
  async function constantProduct(changes: readonly AccountChange[], byKey: ReadonlyMap<string, FollowedPool>) {
    const found = new Map<string, { vaultKeys: [string, string]; config: string }>();
    for (const change of changes) {
      if (byKey.get(change.key)?.variant !== 'cpmm' || change.account === null) continue;
      const decoded = raydium.decodeCpmmPool(change.account, change.account.owner);
      if (decoded.ok)
        found.set(change.key, {
          vaultKeys: [decoded.value.token0Vault, decoded.value.token1Vault],
          config: decoded.value.ammConfig,
        });
    }
    const out = new Map<
      string,
      {
        vaults: readonly [SolanaAccount | null, SolanaAccount | null];
        fees: NonNullable<FollowedPool['fees']>;
        rates: { tradeFeeRate: bigint; creatorFeeRate: bigint };
      }
    >();
    if (found.size === 0) return out;
    const keys = [...new Set([...found.values()].flatMap((entry) => [...entry.vaultKeys, entry.config]))];
    const accounts = new Map(keys.map((key) => [key, null as SolanaAccount | null]));
    for (let from = 0; from < keys.length; from += READ_BATCH) {
      const batch = keys.slice(from, from + READ_BATCH);
      (await deps.read(batch)).forEach((account, at) => {
        accounts.set(batch[at] as string, account);
      });
    }
    for (const [pool, entry] of found) {
      const config = accounts.get(entry.config);
      const decoded = config && raydium.decodeCpmmConfig(config, config.owner);
      if (!decoded?.ok) continue;
      out.set(pool, {
        vaults: [accounts.get(entry.vaultKeys[0]) ?? null, accounts.get(entry.vaultKeys[1]) ?? null],
        fees: { protocolFeeRate: decoded.value.protocolFeeRate, fundFeeRate: decoded.value.fundFeeRate },
        rates: { tradeFeeRate: decoded.value.tradeFeeRate, creatorFeeRate: decoded.value.creatorFeeRate },
      });
    }
    return out;
  }

  /**
   * For each changed concentrated pool, the trade fee rate of its config: one read for all of them (the configs are few,
   * so the keys are deduplicated). A pool whose config cannot be read or decoded is absent and its row keeps no fee.
   */
  async function clmmRates(changes: readonly AccountChange[], byKey: ReadonlyMap<string, FollowedPool>) {
    const configOf = new Map<string, string>();
    for (const change of changes) {
      if (byKey.get(change.key)?.variant !== 'clmm' || change.account === null) continue;
      const decoded = raydium.decodeClmmPool(change.account, change.account.owner);
      if (decoded.ok) configOf.set(change.key, decoded.pool.ammConfig);
    }
    const rates = new Map<string, bigint>();
    if (configOf.size === 0) return rates;
    const keys = [...new Set(configOf.values())];
    const accounts = new Map<string, SolanaAccount | null>();
    for (let from = 0; from < keys.length; from += READ_BATCH) {
      const batch = keys.slice(from, from + READ_BATCH);
      (await deps.read(batch)).forEach((account, at) => {
        accounts.set(batch[at] as string, account);
      });
    }
    for (const [pool, key] of configOf) {
      const account = accounts.get(key);
      const decoded = account && raydium.decodeClmmConfig(account, account.owner);
      if (decoded?.ok) rates.set(pool, BigInt(decoded.config.tradeFeeRate));
    }
    return rates;
  }

  return async function apply(changes: readonly AccountChange[], signal = new AbortController().signal): Promise<void> {
    const byKey = new Map(deps.pools().map((pool) => [pool.key, pool]));
    const states: Insertable<DB['market.pool_state']>[] = [];
    const changed = new Map<string, { pool: FollowedPool; slot: number }>();
    const extra = await constantProduct(changes, byKey);
    const clmm = await clmmRates(changes, byKey);
    for (const change of changes) {
      let pool = byKey.get(change.key);
      if (pool === undefined || change.account === null) continue;
      const more = extra.get(pool.key);
      const rate = clmm.get(pool.key);
      const state = poolState({
        poolId: BigInt(pool.poolId),
        slot: change.slot,
        observedAt: new Date(deps.now()),
        pool: change.account,
        ...(more && { vaults: more.vaults, rates: more.rates }),
        ...(rate !== undefined && { tradeFeeRate: rate }),
      });
      if (!state.ok) throw new Error(`pool ${pool.key}: ${state.reason}`);
      states.push(state.row);
      if (more) pool = { ...pool, fees: more.fees };
      changed.set(pool.key, { pool, slot: Math.max(change.slot, changed.get(pool.key)?.slot ?? 0) });
    }
    await upsertPoolStates(db, states);
    if (deps.depth) {
      const targets = changes.flatMap((change): DepthTarget[] => {
        const pool = byKey.get(change.key);
        if ((pool?.variant !== 'clmm' && pool?.variant !== 'dlmm') || change.account === null) return [];
        return [
          { variant: pool.variant, key: pool.key, poolId: pool.poolId, slot: change.slot, account: change.account },
        ];
      });
      if (targets.length > 0)
        await deps.depth(targets).catch((error: unknown) => {
          if (deps.depthFailed === undefined) throw error;
          deps.depthFailed(error);
        });
    }
    const directory: PoolDirectory = new Map(
      deps
        .pools()
        .map((pool) => [
          pool.key,
          { poolId: pool.poolId, decimals0: pool.decimals0, decimals1: pool.decimals1, binStep: pool.binStep },
        ]),
    );
    for (const { pool, slot } of changed.values()) {
      const limits = deps.retry?.settings() ?? { swapAttempts: 1, swapRetryMs: 0 };
      for (let attempt = 1; attempt <= limits.swapAttempts; attempt++) {
        if (signal.aborted) return;
        const held = await checkpointOf(pool.key);
        let polled: Awaited<ReturnType<SwapSource>>;
        try {
          polled = await source(pool, held.cursor, slot);
        } catch (error) {
          if (signal.aborted) return;
          if (deps.retry === undefined) throw error;
          if (attempt === limits.swapAttempts) {
            deps.retry.exhausted(pool.key, attempt);
            break;
          }
          await deps.retry.clock.sleep(Math.min(60_000, limits.swapRetryMs * 2 ** (attempt - 1)), signal);
          continue;
        }
        if (signal.aborted) return;
        if (polled.refused.length > 0) deps.refused(pool.key, polled.refused);
        if (polled.gap) {
          deps.gap(pool.key);
          break;
        }
        if (polled.advance !== undefined && polled.advance.signature !== held.cursor) {
          await writeSolanaSwaps({
            db,
            chainNo,
            pool: pool.key,
            expect: held.revision,
            advance: polled.advance,
            swaps: polled.swaps,
            directory,
          });
          revisions.set(pool.key, { revision: held.revision + 1n, cursor: polled.advance.signature });
        }
        if (!polled.pending) break;
        if (attempt === limits.swapAttempts) deps.retry?.exhausted(pool.key, attempt);
        else await deps.retry?.clock.sleep(Math.min(60_000, limits.swapRetryMs * 2 ** (attempt - 1)), signal);
      }
    }
  };
}
