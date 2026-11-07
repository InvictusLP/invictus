import { candleKey, swapStreamKey } from '@invictus/contracts/internal';
import type { LivePort } from '@invictus/data';
import { describe, expect, it } from 'vitest';
import type { BatchOutput, SwapEvent } from '../indexing/context.ts';
import type { PoolDirectory } from '../store/flush.ts';
import { publishSwapsAndCandles } from './swaps.ts';

const directory: PoolDirectory = new Map([
  ['0xa', { poolId: '7', decimals0: 18, decimals1: 6 }],
  ['0xb', { poolId: '8', decimals0: 18, decimals1: 6 }],
]);
const bounds = { length: 100, ttlSeconds: 60 };
const event = (block: number, logIndex: number) => ({
  block,
  logIndex,
  timeMs: 1_800_000_000_999,
  txHash: `0x${'A'.repeat(64)}`,
});
const swap = (pool: string, block: number, logIndex: number) =>
  ({
    pool,
    amount0: 5n,
    amount1: -7n,
    sender: `0x${'B'.repeat(40)}`,
    event: event(block, logIndex),
  }) as unknown as SwapEvent;
const touched = (revision: bigint) =>
  ({ draft: {}, revision, block: 1, timeMs: 1 }) as BatchOutput['touched'] extends ReadonlyMap<string, infer T>
    ? T
    : never;
const row = (pool: number, resolution: string, time: number, close: string) =>
  ({
    pool_id: pool,
    resolution,
    bucket: new Date(time * 1000),
    open: '1',
    high: '2',
    low: '1',
    close,
    volume0: '10',
    volume1: 20n,
    trades: 2,
  }) as never;

function recorder() {
  const calls: { key: string; args: readonly string[] }[] = [];
  let inFlight = 0;
  let peak = 0;
  const port: LivePort = {
    run: async (_script, keys, args) => {
      peak = Math.max(peak, ++inFlight);
      await Promise.resolve();
      inFlight--;
      calls.push({ key: keys[0] as string, args });
      return 1;
    },
    command: async () => 0,
    pipeline: async (calls) => calls.map(() => 0),
  };
  return { port, calls, peak: () => peak };
}

describe('publishSwapsAndCandles', () => {
  it('sends each pool its swaps by block and log index, and its newest candle per interval under the pool revision', async () => {
    const { port, calls } = recorder();
    const output = {
      swaps: [swap('0xa', 10, 1), swap('0xa', 10, 4), swap('0xb', 11, 0)],
      touched: new Map([
        ['0xa', touched(40n)],
        ['0xb', touched(50n)],
      ]),
    };
    const candles = [row(7, '1m', 60, '3'), row(7, '1m', 120, '4'), row(7, '5m', 0, '4'), row(8, '1m', 120, '9')];
    await publishSwapsAndCandles(port, 'local', directory, output, candles, bounds, 8);

    const swaps = calls.filter(({ key }) => key.startsWith('local:swaps:'));
    expect(swaps.map(({ key }) => key)).toEqual([swapStreamKey('local', '7'), swapStreamKey('local', '8')]);
    expect(swaps[0]?.args.slice(1, 3)).toEqual(['100', '60']);
    expect(swaps[0]?.args.filter((_, i) => i >= 4 && i % 2 === 0)).toEqual(['10-1', '10-4']);
    expect(JSON.parse(swaps[0]?.args[5] as string)).toEqual({
      id: '10-1',
      time: 1_800_000_000,
      amount0: '5',
      amount1: '-7',
      txHash: `0x${'a'.repeat(64)}`,
      sender: `0x${'b'.repeat(40)}`,
    });

    const stored = calls.filter(({ key }) => key.startsWith('local:candle:'));
    expect(stored.map(({ key }) => key).sort()).toEqual(
      [candleKey('local', '7', '1m'), candleKey('local', '7', '5m'), candleKey('local', '8', '1m')].sort(),
    );
    const seven = stored.find(({ key }) => key === candleKey('local', '7', '1m'));
    expect(JSON.parse(seven?.args[1] as string)).toMatchObject({
      writer: 'candle',
      rev: '40',
      candle: { interval: '1m', time: 120, quote: { close: '4' }, volume_token1: '20', usd_coverage: 'none' },
    });
  });

  it('bounds the scripts in flight, and fails on a pool without a row or a concurrency below one', async () => {
    const { port, calls, peak } = recorder();
    const output = {
      swaps: [swap('0xa', 1, 0), swap('0xb', 1, 1)],
      touched: new Map([['0xa', touched(1n)]]),
    };
    await publishSwapsAndCandles(port, 'local', directory, output, [], bounds, 1);
    expect(peak()).toBe(1);
    expect(calls).toHaveLength(2);
    await expect(publishSwapsAndCandles(port, 'local', directory, output, [], bounds, 0)).rejects.toThrow(RangeError);
    await expect(
      publishSwapsAndCandles(
        port,
        'local',
        directory,
        { swaps: [swap('0xc', 1, 0)], touched: new Map() },
        [],
        bounds,
        4,
      ),
    ).rejects.toThrow('0xc');
  });
});
