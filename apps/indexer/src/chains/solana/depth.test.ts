import type { SolanaAccount } from '@invictus/chains';
import type { DB } from '@invictus/db';
import { upsertPoolDepths } from '@invictus/db';
import { raydium } from '@invictus/protocols';
import { raydiumClmmExtension, raydiumClmmPool } from '@invictus/protocols/tests';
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
function tickArray(start: number, options: { net?: bigint; orders?: boolean; pool?: string } = {}): SolanaAccount {
  const data = new Uint8Array(10_240);
  data.set([0xc0, 0x9b, 0x55, 0xcd, 0x31, 0xf9, 0x81, 0x2a]);
  data.set(getAddressEncoder().encode((options.pool ?? poolKey) as never), 8);
  const v = new DataView(data.buffer);
  v.setInt32(40, start, true);
  const net = options.net ?? 1000n;
  v.setInt32(44, start, true);
  v.setBigUint64(48, BigInt.asUintN(64, net), true);
  v.setBigUint64(56, BigInt.asUintN(64, net >> 64n), true);
  v.setBigUint64(64, net < 0n ? -net : net, true);
  if (options.orders) v.setBigUint64(44 + 124, 1n, true);
  return { owner: program, data, lamports: 1n };
}

const target = { key: poolKey, poolId: '7', slot: 123, account: { ...raydiumClmmPool, lamports: 1n } };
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
