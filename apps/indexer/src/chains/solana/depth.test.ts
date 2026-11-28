import type { SolanaAccount } from '@invictus/chains';
import type { DB } from '@invictus/db';
import { upsertPoolDepths } from '@invictus/db';
import { meteora, raydium } from '@invictus/protocols';
import { meteoraLbPair, raydiumClmmExtension, raydiumClmmPool } from '@invictus/protocols/tests';
import { getAddressEncoder, getProgramDerivedAddress } from '@solana/kit';
import type { Kysely } from 'kysely';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDepthRefresh } from './depth.ts';

vi.mock('@invictus/db', () => ({ upsertPoolDepths: vi.fn() }));

const program = raydiumClmmPool.owner;
const poolKey = raydiumClmmExtension.pool;
const decoded = raydium.decodeClmmPool(raydiumClmmPool, program);
if (!decoded.ok) throw new Error('fixture does not decode');
const extensionAccount = (): SolanaAccount => ({ ...raydiumClmmExtension.account, lamports: 1n });
const listed = raydium.tickArrayStarts(decoded.pool, poolKey, extensionAccount(), program);
if (!listed.ok) throw new Error('fixture has no arrays');
const starts = listed.starts;

const seeds = (start: number) => {
  const index = new Uint8Array(4);
  new DataView(index.buffer).setInt32(0, start, false);
  return [new TextEncoder().encode('tick_array'), getAddressEncoder().encode(poolKey as never), index];
};
const keyOf = new Map<string, number>();
for (const start of starts) {
  const [key] = await getProgramDerivedAddress({ programAddress: program as never, seeds: seeds(start) });
  keyOf.set(key, start);
}

// One initialised tick at the start of every array, holding `net`; `orders` rests limit orders on it.
function tickArray(
  start: number,
  options: { net?: bigint; gross?: bigint; orders?: boolean; pool?: string } = {},
): SolanaAccount {
  const data = new Uint8Array(10_240);
  data.set([0xc0, 0x9b, 0x55, 0xcd, 0x31, 0xf9, 0x81, 0x2a]);
  data.set(getAddressEncoder().encode((options.pool ?? poolKey) as never), 8);
  const v = new DataView(data.buffer);
  v.setInt32(40, start, true);
  const net = options.net ?? 1000n;
  v.setInt32(44, start, true);
  v.setBigUint64(48, BigInt.asUintN(64, net), true);
  v.setBigUint64(56, BigInt.asUintN(64, net >> 64n), true);
  v.setBigUint64(64, options.gross ?? (net < 0n ? -net : net), true);
  if (options.orders) v.setBigUint64(44 + 124, 1n, true);
  return { owner: program, data, lamports: 1n };
}

const target = {
  variant: 'clmm' as const,
  key: poolKey,
  poolId: '7',
  slot: 123,
  account: { ...raydiumClmmPool, lamports: 1n },
};
const settings = { depthMaxArrays: 1_000, depthRefreshMs: 60_000 };

function harness(arrays: (start: number) => SolanaAccount | null = (start) => tickArray(start)) {
  const reads: number[] = [];
  const report = vi.fn();
  let at = 0;
  const refresh = createDepthRefresh({
    db: {} as Kysely<DB>,
    read: async (keys) => {
      reads.push(keys.length);
      return keys.map((key) => {
        const start = keyOf.get(key);
        return start === undefined ? extensionAccount() : arrays(start);
      });
    },
    settings: () => settings,
    now: () => at,
    report,
  });
  return {
    refresh,
    reads,
    report,
    advance: (ms: number) => {
      at += ms;
    },
  };
}
const stored = () => vi.mocked(upsertPoolDepths).mock.calls.flatMap(([, rows]) => rows);

beforeEach(() => vi.clearAllMocks());

describe('createDepthRefresh', () => {
  it('stores one ascending point per array, read in batches of 100 after the extension', async () => {
    const h = harness();
    await h.refresh([target]);
    expect(h.reads).toEqual([
      1,
      ...Array.from({ length: Math.ceil(starts.length / 100) }, (_, i) => Math.min(100, starts.length - i * 100)),
    ]);
    const [row] = stored();
    expect(row).toMatchObject({
      pool_id: '7',
      grid: 'ticks',
      state: 'exact',
      reason: null,
      block_number: '123',
      revision: (123n << 32n).toString(),
    });
    expect(row?.points).toEqual(starts.map((tick) => ({ tick, net: '1000' })));
  });

  it('reads a pool at most once per refresh interval', async () => {
    const h = harness();
    await h.refresh([target]);
    await h.refresh([target]);
    h.advance(60_000);
    await h.refresh([target]);
    expect(vi.mocked(upsertPoolDepths)).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a missing array', () => null, 'array-missing'],
    ['limit orders on a tick', (start: number) => tickArray(start, { orders: true }), 'limit-orders'],
    ['an initialised tick with no net', (start: number) => tickArray(start, { net: 0n, gross: 5n }), 'zero-net-tick'],
    [
      'an array of another pool',
      (start: number) => tickArray(start, { pool: 'So11111111111111111111111111111111111111112' }),
      'array-mismatch',
    ],
  ])('stores unavailable for %s, never a partial list', async (_name, arrays, reason) => {
    const h = harness(arrays);
    await h.refresh([target]);
    expect(stored()).toEqual([expect.objectContaining({ state: 'unavailable', reason, points: [] })]);
    expect(h.report).toHaveBeenCalledWith(poolKey, reason);
  });

  it('stores unavailable for a pool with more arrays than the cap, reading nothing past the extension', async () => {
    const h = harness();
    settings.depthMaxArrays = starts.length - 1;
    await h.refresh([target]);
    settings.depthMaxArrays = 1_000;
    expect(stored()).toEqual([expect.objectContaining({ state: 'unavailable', reason: 'too-many-arrays' })]);
    expect(h.reads).toEqual([1]);
  });
});

const lbKey = 'BGm1tav58oGcsQJehL9WXBFXF7D27vZsKefj4xJKD5Y';
const lbProgram = meteoraLbPair.owner;
const lbDecoded = meteora.decodeLbPair(meteoraLbPair, lbProgram);
if (!lbDecoded.ok) throw new Error('fixture does not decode');
const binList = meteora.binArrayIndexes(lbDecoded.pair, lbKey, null, lbProgram);
if (!binList.ok) throw new Error('fixture lists no arrays');
const lb = { variant: 'dlmm' as const, key: lbKey, poolId: '9', slot: 55, account: { ...meteoraLbPair, lamports: 1n } };
const binKeys = new Map<string, number>();
const lbBytes = getAddressEncoder().encode(lbKey as never);
for (const index of binList.indexes) {
  const raw = new Uint8Array(8);
  new DataView(raw.buffer).setBigInt64(0, BigInt(index), true);
  const [key] = await getProgramDerivedAddress({
    programAddress: lbProgram as never,
    seeds: [new TextEncoder().encode('bin_array'), lbBytes, raw],
  });
  binKeys.set(key, index);
}

describe('createDepthRefresh for a DLMM pool', () => {
  // One bin per array, the first, holding 7 of X and 9 of Y; `orders` rests an order on it.
  function binArrayOf(index: number, options: { orders?: boolean; index?: number } = {}): SolanaAccount {
    const data = new Uint8Array(56 + 70 * 144);
    data.set([92, 142, 92, 220, 5, 148, 70, 181]);
    const v = new DataView(data.buffer);
    v.setBigInt64(8, BigInt(options.index ?? index), true);
    data.set(lbBytes, 24);
    v.setBigUint64(56, 7n, true);
    v.setBigUint64(64, 9n, true);
    if (options.orders) v.setBigUint64(56 + 112, 1n, true);
    return { owner: lbProgram, data, lamports: 1n };
  }

  function run(arrays: (index: number) => SolanaAccount | null) {
    const refresh = createDepthRefresh({
      db: {} as Kysely<DB>,
      read: async (keys) =>
        keys.map((key) => {
          const index = binKeys.get(key);
          return index === undefined ? null : arrays(index);
        }),
      settings: () => settings,
      now: () => 0,
      report: vi.fn(),
    });
    return refresh([lb]);
  }

  it('stores the non-empty bins of the arrays the pool bitmap lists, with the active bin', async () => {
    await run((index) => binArrayOf(index));
    const [row] = stored();
    expect(row).toMatchObject({
      grid: 'bins',
      state: 'exact',
      active_id: lbDecoded.pair.activeId,
      revision: (55n << 32n).toString(),
    });
    expect(row?.points).toEqual(binList.indexes.map((index) => ({ bin: index * 70, x: '7', y: '9' })));
  });

  it.each([
    ['a missing array', () => null, 'array-missing'],
    ['an order resting in a bin', (index: number) => binArrayOf(index, { orders: true }), 'limit-orders'],
    ['an array of another index', (index: number) => binArrayOf(index, { index: index + 1 }), 'array-mismatch'],
  ])('stores unavailable for %s', async (_name, arrays, reason) => {
    await run(arrays);
    expect(stored()).toEqual([expect.objectContaining({ grid: 'bins', state: 'unavailable', reason, points: [] })]);
  });
});
