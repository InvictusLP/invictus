import type { SolanaAccount } from '@invictus/chains';
import { tickPointsSchema } from '@invictus/data';
import { type DB, upsertPoolDepths } from '@invictus/db';
import { raydium } from '@invictus/protocols';
import { getAddressEncoder, getProgramDerivedAddress } from '@solana/kit';
import type { Insertable, Kysely } from 'kysely';

/** `getMultipleAccounts` answers at most this many keys. */
const READ_BATCH = 100;
const text = new TextEncoder();
const address = getAddressEncoder();

export type DepthSettings = () => Readonly<{ depthMaxArrays: number; depthRefreshMs: number }>;

export type DepthDeps = Readonly<{
  db: Kysely<DB>;
  read: (keys: readonly string[]) => Promise<readonly (SolanaAccount | null)[]>;
  settings: DepthSettings;
  now: () => number;
  /** A pool whose depth could not be stored: its stored row is marked unavailable with this reason. */
  report: (pool: string, reason: string) => void;
}>;

export type DepthTarget = Readonly<{ key: string; poolId: string; slot: number; account: SolanaAccount }>;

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

  async function build(target: DepthTarget): Promise<Insertable<DB['market.pool_depth']>> {
    const base = { pool_id: target.poolId, grid: 'ticks' as const, active_id: null, revision: revisionAt(target.slot) };
    const row = { ...base, block_number: String(target.slot) };
    const unavailable = (reason: string) => {
      deps.report(target.key, reason);
      return { ...row, points: [], state: 'unavailable' as const, reason };
    };
    const program = target.account.owner;
    const pool = raydium.decodeClmmPool(target.account, program);
    if (!pool.ok) return unavailable(pool.error.reason);
    const poolKey = new Uint8Array(address.encode(target.key as Parameters<typeof address.encode>[0]));
    const extensionKey = await derive(program, [text.encode('pool_tick_array_bitmap_extension'), poolKey]);
    const [extension] = await deps.read([extensionKey]);
    if (!extension) return unavailable('extension-missing');
    const starts = raydium.tickArrayStarts(pool.pool, target.key, extension, program);
    if (!starts.ok) return unavailable(starts.error.reason);
    if (starts.starts.length > deps.settings().depthMaxArrays) return unavailable('too-many-arrays');
    const keys = await Promise.all(
      starts.starts.map((start) => derive(program, [text.encode('tick_array'), poolKey, int32BE(start)])),
    );
    const points: { tick: number; net: string }[] = [];
    for (let from = 0; from < keys.length; from += READ_BATCH) {
      const accounts = await deps.read(keys.slice(from, from + READ_BATCH));
      for (const [at, account] of accounts.entries()) {
        if (!account) return unavailable('array-missing');
        const array = raydium.decodeTickArray(account, program, pool.pool.tickSpacing);
        if (!array.ok) return unavailable(array.error.reason);
        if (array.tickArray.pool !== target.key || array.tickArray.startTickIndex !== starts.starts[from + at])
          return unavailable('array-mismatch');
        for (const tick of array.tickArray.ticks) {
          if (tick.hasLimitOrders) return unavailable('limit-orders');
          if (tick.liquidityNet !== 0n) points.push({ tick: tick.tick, net: tick.liquidityNet.toString() });
        }
      }
    }
    // Arrays were read in ascending start order, ticks ascend within one: the points ascend.
    if (!tickPointsSchema.safeParse(points).success) return unavailable('too-many-points');
    return { ...row, points, state: 'exact', reason: null };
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
