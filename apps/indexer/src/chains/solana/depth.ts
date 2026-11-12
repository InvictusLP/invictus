import type { SolanaAccount } from '@invictus/chains';
import { binPointsSchema, tickPointsSchema } from '@invictus/data';
import { type DB, upsertPoolDepths } from '@invictus/db';
import { meteora, raydium } from '@invictus/protocols';
import { getAddressEncoder, getProgramDerivedAddress } from '@solana/kit';
import type { Insertable, Kysely } from 'kysely';

/** `getMultipleAccounts` answers at most this many keys. */
const READ_BATCH = 100;
const text = new TextEncoder();
const address = getAddressEncoder();

type DepthSettings = () => Readonly<{ depthMaxArrays: number; depthRefreshMs: number }>;

export type DepthDeps = Readonly<{
  db: Kysely<DB>;
  read: (keys: readonly string[]) => Promise<readonly (SolanaAccount | null)[]>;
  settings: DepthSettings;
  now: () => number;
  /** A pool whose depth could not be stored: its stored row is marked unavailable with this reason. */
  report: (pool: string, reason: string) => void;
}>;

export type DepthTarget = Readonly<{
  variant: 'clmm' | 'dlmm';
  key: string;
  poolId: string;
  slot: number;
  account: SolanaAccount;
}>;

const int64LE = (value: number) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, BigInt(value), true);
  return out;
};

const int32BE = (value: number) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, false);
  return out;
};

async function derive(
  program: string,
  seeds: Parameters<typeof getProgramDerivedAddress>[0]['seeds'],
): Promise<string> {
  const [key] = await getProgramDerivedAddress({
    programAddress: program as Parameters<typeof getProgramDerivedAddress>[0]['programAddress'],
    seeds,
  });
  return key;
}

/** The revision a row written at `slot` carries: the slot in the high half, as every depth writer does. */
const revisionAt = (slot: number) => (BigInt(slot) << 32n).toString();

/**
 * Stores the initialised ticks of each changed CLMM pool: the pool's bitmap and its extension give the arrays that
 * exist, which are read in batches of 100 keys and folded into points of net liquidity. A pool is read at most once per
 * `depthRefreshMs`; a pool with more arrays than `depthMaxArrays`, an array that cannot be decoded, or a tick holding
 * limit orders (whose fills crossing it would change, unmodelled) is stored as unavailable with its reason, never as a
 * partial list. Cost per pool: 2 + ceil(arrays / 100) reads, O(arrays × 60) work.
 */
export function createDepthRefresh(deps: DepthDeps) {
  const { db } = deps;
  const last = new Map<string, number>();

  /** Reads the accounts in batches of 100 and hands each to `each`, which returns a reason to stop. */
  async function scan(
    keys: readonly string[],
    each: (account: SolanaAccount | null, at: number) => string | undefined,
  ): Promise<string | undefined> {
    for (let from = 0; from < keys.length; from += READ_BATCH) {
      const accounts = await deps.read(keys.slice(from, from + READ_BATCH));
      for (const [at, account] of accounts.entries()) {
        const reason = each(account, from + at);
        if (reason !== undefined) return reason;
      }
    }
    return undefined;
  }

  async function build(target: DepthTarget): Promise<Insertable<DB['market.pool_depth']>> {
    const program = target.account.owner;
    const grid = target.variant === 'dlmm' ? ('bins' as const) : ('ticks' as const);
    const row = { pool_id: target.poolId, grid, revision: revisionAt(target.slot), block_number: String(target.slot) };
    const unavailable = (reason: string, active_id: number | null = null) => {
      deps.report(target.key, reason);
      return { ...row, active_id, points: [], state: 'unavailable' as const, reason };
    };
    const poolKey = new Uint8Array(address.encode(target.key as Parameters<typeof address.encode>[0]));
    const limit = deps.settings().depthMaxArrays;

    if (target.variant === 'dlmm') {
      const pair = meteora.decodeLbPair(target.account, program);
      if (!pair.ok) return unavailable(pair.error.reason);
      const active = pair.pair.activeId;
      const [extension] = await deps.read([await derive(program, [text.encode('bitmap'), poolKey])]);
      const listed = meteora.binArrayIndexes(pair.pair, target.key, extension ?? null, program);
      if (!listed.ok) return unavailable(listed.error.reason, active);
      if (listed.beyond) return unavailable('arrays-beyond-bitmap', active);
      if (listed.indexes.length > limit) return unavailable('too-many-arrays', active);
      const keys = await Promise.all(
        listed.indexes.map((index) => derive(program, [text.encode('bin_array'), poolKey, int64LE(index)])),
      );
      const points: { bin: number; x: string; y: string }[] = [];
      const failed = await scan(keys, (account, at) => {
        if (!account) return 'array-missing';
        const array = meteora.decodeBinArray(account, program);
        if (!array.ok) return array.error.reason;
        if (array.array.lbPair !== target.key || array.array.index !== BigInt(listed.indexes[at] as number))
          return 'array-mismatch';
        for (const [i, bin] of array.array.bins.entries()) {
          if (bin.openOrderAmount > 0n || bin.processedOrderRemaining > 0n) return 'limit-orders';
          if (bin.amountX > 0n || bin.amountY > 0n)
            points.push({
              bin: Number(array.array.index) * meteora.BINS_PER_ARRAY + i,
              x: bin.amountX.toString(),
              y: bin.amountY.toString(),
            });
        }
        return undefined;
      });
      if (failed !== undefined) return unavailable(failed, active);
      if (!binPointsSchema.safeParse(points).success) return unavailable('too-many-points', active);
      return { ...row, active_id: active, points, state: 'exact', reason: null };
    }

    const pool = raydium.decodeClmmPool(target.account, program);
    if (!pool.ok) return unavailable(pool.error.reason);
    const [extension] = await deps.read([
      await derive(program, [text.encode('pool_tick_array_bitmap_extension'), poolKey]),
    ]);
    if (!extension) return unavailable('extension-missing');
    const starts = raydium.tickArrayStarts(pool.pool, target.key, extension, program);
    if (!starts.ok) return unavailable(starts.error.reason);
    if (starts.starts.length > limit) return unavailable('too-many-arrays');
    const keys = await Promise.all(
      starts.starts.map((start) => derive(program, [text.encode('tick_array'), poolKey, int32BE(start)])),
    );
    const points: { tick: number; net: string }[] = [];
    const failed = await scan(keys, (account, at) => {
      if (!account) return 'array-missing';
      const array = raydium.decodeTickArray(account, program, pool.pool.tickSpacing);
      if (!array.ok) return array.error.reason;
      if (array.tickArray.pool !== target.key || array.tickArray.startTickIndex !== starts.starts[at])
        return 'array-mismatch';
      for (const tick of array.tickArray.ticks) {
        if (tick.hasLimitOrders) return 'limit-orders';
        // An initialised tick with no net is not a point the stored shape can hold, and a quote must cross it.
        if (tick.liquidityNet === 0n) return 'zero-net-tick';
        points.push({ tick: tick.tick, net: tick.liquidityNet.toString() });
      }
      return undefined;
    });
    if (failed !== undefined) return unavailable(failed);
    // Arrays were read in ascending start order, ticks ascend within one: the points ascend.
    if (!tickPointsSchema.safeParse(points).success) return unavailable('too-many-points');
    return { ...row, active_id: null, points, state: 'exact', reason: null };
  }

  return async function refresh(targets: readonly DepthTarget[]): Promise<void> {
    const due = targets.filter(
      (t) => deps.now() - (last.get(t.key) ?? Number.NEGATIVE_INFINITY) >= deps.settings().depthRefreshMs,
    );
    if (due.length === 0) return;
    const rows: Insertable<DB['market.pool_depth']>[] = [];
    for (const target of due) {
      rows.push(await build(target));
      last.set(target.key, deps.now());
    }
    await upsertPoolDepths(db, rows);
  };
}
