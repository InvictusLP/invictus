import type { PoolTopicPayload } from '@invictus/contracts/internal';
import type { LivePort } from '@invictus/data';
import { describe, expect, it } from 'vitest';
import type { BatchOutput } from '../indexing/context.ts';
import type { PoolDirectory } from '../store/flush.ts';
import { publishWarm } from './warm.ts';

type Touched = BatchOutput['touched'] extends ReadonlyMap<string, infer T> ? T : never;
const draft = (over: Partial<Touched['draft']> = {}): Touched['draft'] => ({
  sqrtPrice: null,
  tick: null,
  liquidity: null,
  feePpb: null,
  extra: {},
  ...over,
});
const at = (revision: bigint, over: Partial<Touched['draft']>): Touched => ({
  draft: draft(over),
  revision,
  block: 1,
  timeMs: 1,
});
const directory: PoolDirectory = new Map([
  ['0xa', { poolId: '7', decimals0: 18, decimals1: 6 }],
  ['0xb', { poolId: '8', decimals0: 18, decimals1: 6 }],
]);

/** A port that records the message of each script call and answers `written`. */
function recorder(written: (key: string) => number) {
  const sent: { key: string; payload: PoolTopicPayload }[] = [];
  let inFlight = 0;
  let peak = 0;
  const port: LivePort = {
    run: async (_script, keys, args) => {
      peak = Math.max(peak, ++inFlight);
      await Promise.resolve();
      inFlight--;
      sent.push({ key: keys[0] as string, payload: JSON.parse(args[1] as string) });
      return written(keys[0] as string);
    },
    command: async () => 0,
    pipeline: async (calls) => calls.map(() => 0),
  };
  return { port, sent, peak: () => peak };
}

describe('publishWarm', () => {
  it('publishes each touched pool under its row id with its revision as text and only the fields it knows', async () => {
    const { port, sent } = recorder(() => 1);
    const touched = new Map([
      ['0xa', at(2n ** 60n, { sqrtPrice: 5n, tick: -3, liquidity: 0n })],
      ['0xb', at(9n, { feePpb: 3000n })],
    ]);
    expect(await publishWarm(port, 'local', directory, touched, 8)).toEqual(['7', '8']);
    expect(sent).toEqual([
      {
        key: 'local:pool:7',
        payload: {
          writer: 'event',
          rev: (2n ** 60n).toString(),
          fields: { sqrtPrice: '5', tick: '-3', liquidity: '0' },
        },
      },
      { key: 'local:pool:8', payload: { writer: 'event', rev: '9', fields: { feePpb: '3000' } } },
    ]);
  });

  it('skips a pool with nothing known, reports only the pools stored, and bounds the calls in flight', async () => {
    const { port, sent, peak } = recorder((key) => (key.endsWith(':7') ? 0 : 1));
    const touched = new Map([
      ['0xa', at(1n, { tick: 1 })],
      ['0xb', at(1n, { tick: 2 })],
    ]);
    expect(await publishWarm(port, 'local', directory, touched, 1)).toEqual(['8']);
    expect(peak()).toBe(1);
    const none = recorder(() => 1);
    expect(await publishWarm(none.port, 'local', directory, new Map([['0xa', at(1n, {})]]), 8)).toEqual([]);
    expect(none.sent).toEqual([]);
    expect(sent).toHaveLength(2);
  });

  it('fails when a pool has no row, before publishing anything', async () => {
    const { port, sent } = recorder(() => 1);
    const touched = new Map([
      ['0xa', at(1n, { tick: 1 })],
      ['0xc', at(1n, { tick: 1 })],
    ]);
    await expect(publishWarm(port, 'local', directory, touched, 8)).rejects.toThrow('0xc');
    expect(sent).toEqual([]);
  });

  it('refuses a concurrency below one, which would never advance', async () => {
    const { port } = recorder(() => 1);
    const touched = new Map([['0xa', at(1n, { tick: 1 })]]);
    for (const bad of [0, -1, 1.5, Number.NaN])
      await expect(publishWarm(port, 'local', directory, touched, bad)).rejects.toThrow(RangeError);
  });
});
