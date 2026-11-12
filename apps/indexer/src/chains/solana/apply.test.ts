import type { DB } from '@invictus/db';
import { upsertPoolStates } from '@invictus/db';
import { raydium } from '@invictus/protocols';
import { raydiumClmmPool, raydiumCpmm } from '@invictus/protocols/tests';
import type { Kysely } from 'kysely';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApply, type FollowedPool } from './apply.ts';
import type { SwapSource } from './source.ts';

vi.mock('@invictus/db', () => ({
  getCheckpoint: vi.fn(async () => ({ revision: 0, cursor_hash: null })),
  startCheckpoint: vi.fn(),
  upsertPoolStates: vi.fn(),
}));
vi.mock('./store.ts', () => ({ writeSolanaSwaps: vi.fn() }));
const pool: FollowedPool = {
  key: 'pool',
  poolId: '1',
  variant: 'clmm',
  token0: 'token',
  decimals0: 9,
  decimals1: 6,
  binStep: null,
};
const change = { key: pool.key, slot: 100, account: { ...raydiumClmmPool, lamports: 1n } };
const empty = { swaps: [], refused: [], cursor: undefined, gap: false, calls: 1 };
function harness(source: SwapSource, controller = new AbortController()) {
  const sleep = vi.fn(async (_ms: number, _signal: AbortSignal) => {});
  const exhausted = vi.fn();
  const apply = createApply({
    db: {} as Kysely<DB>,
    chainNo: 8,
    pools: () => [pool],
    source,
    read: async () => [],
    now: () => 0,
    refused: vi.fn(),
    gap: vi.fn(),
    retry: {
      clock: { now: () => 0, random: () => 0, sleep },
      settings: () => ({ swapAttempts: 3, swapRetryMs: 1000 }),
      exhausted,
    },
  });
  return { apply: () => apply([change], controller.signal), sleep, exhausted };
}
beforeEach(() => vi.clearAllMocks());
describe('finalized swap retries', () => {
  it('retains a pool until finalized context catches up, even with empty history', async () => {
    const source = vi
      .fn<SwapSource>()
      .mockRejectedValueOnce(new Error('minimum context slot not reached'))
      .mockResolvedValue(empty);
    const h = harness(source);
    await h.apply();
    expect(source.mock.calls).toEqual([
      [pool, undefined, 100],
      [pool, undefined, 100],
    ]);
    expect(h.sleep.mock.calls.map(([ms]) => ms)).toEqual([1000]);
    expect(h.exhausted).not.toHaveBeenCalled();
  });
  it('backs off and reports a pool once when finalized reads remain unavailable', async () => {
    const source = vi.fn<SwapSource>().mockRejectedValue(new Error('behind'));
    const h = harness(source);
    await h.apply();
    expect(source).toHaveBeenCalledTimes(3);
    expect(h.sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000]);
    expect(h.exhausted).toHaveBeenCalledExactlyOnceWith(pool.key, 3);
  });
  it('retries a transaction the node cannot return yet', async () => {
    const source = vi
      .fn<SwapSource>()
      .mockResolvedValueOnce({ ...empty, pending: true })
      .mockResolvedValue(empty);
    const h = harness(source);
    await h.apply();
    expect(source).toHaveBeenCalledTimes(2);
    expect(h.exhausted).not.toHaveBeenCalled();
  });
  it('stops retrying on lease loss or shutdown', async () => {
    const controller = new AbortController();
    const source = vi.fn<SwapSource>().mockRejectedValue(new Error('behind'));
    const h = harness(source, controller);
    h.sleep.mockImplementation(async () => {
      controller.abort();
    });
    await h.apply();
    expect(source).toHaveBeenCalledTimes(1);
    expect(h.exhausted).not.toHaveBeenCalled();
  });
});

describe('a constant-product pool', () => {
  it('reads its vaults and config once and states its reserves and the fee shares for its swaps', async () => {
    const cpmm: FollowedPool = { ...pool, key: raydiumCpmm.key, variant: 'cpmm' };
    const decoded = raydium.decodeCpmmPool(raydiumCpmm.pool, raydiumCpmm.pool.owner);
    if (!decoded.ok) throw new Error('fixture does not decode');
    const accounts = new Map([
      [decoded.value.token0Vault, raydiumCpmm.vault0],
      [decoded.value.token1Vault, raydiumCpmm.vault1],
      [decoded.value.ammConfig, raydiumCpmm.config],
    ]);
    const read = vi.fn(async (keys: readonly string[]) =>
      keys.map((key) => ({ ...(accounts.get(key) as NonNullable<ReturnType<typeof accounts.get>>), lamports: 1n })),
    );
    const source = vi.fn<SwapSource>().mockResolvedValue(empty);
    await createApply({
      db: {} as Kysely<DB>,
      chainNo: 8,
      pools: () => [cpmm],
      source,
      read,
      now: () => 0,
      refused: vi.fn(),
      gap: vi.fn(),
    })([{ key: cpmm.key, slot: 100, account: { ...raydiumCpmm.pool, lamports: 1n } }]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(new Set(read.mock.calls[0]?.[0])).toEqual(new Set(accounts.keys()));
    expect(vi.mocked(upsertPoolStates).mock.calls[0]?.[1]).toHaveLength(1);
    expect(source.mock.calls[0]?.[0].fees).toEqual({ protocolFeeRate: 120_000n, fundFeeRate: 40_000n });
  });
});

describe('depth refresh', () => {
  const build = (depth: () => Promise<void>, depthFailed?: (e: unknown) => void) =>
    createApply({
      db: {} as Kysely<DB>,
      chainNo: 8,
      pools: () => [pool],
      source: vi.fn<SwapSource>().mockResolvedValue(empty),
      read: async () => [],
      depth: vi.fn(depth),
      ...(depthFailed && { depthFailed }),
      now: () => 0,
      refused: vi.fn(),
      gap: vi.fn(),
    });

  it('hands a changed CLMM pool to the refresh, and a failure is reported without stopping the swaps', async () => {
    const failed = vi.fn();
    const source = vi.fn<SwapSource>().mockResolvedValue(empty);
    const apply = createApply({
      db: {} as Kysely<DB>,
      chainNo: 8,
      pools: () => [pool],
      source,
      read: async () => [],
      depth: async () => {
        throw new Error('rpc down');
      },
      depthFailed: failed,
      now: () => 0,
      refused: vi.fn(),
      gap: vi.fn(),
    });
    await apply([change]);
    expect(failed).toHaveBeenCalledOnce();
    expect(source).toHaveBeenCalledOnce();
  });

  it('throws a depth failure when nobody reports it', async () => {
    await expect(build(async () => Promise.reject(new Error('rpc down')))([change])).rejects.toThrow('rpc down');
  });
});
