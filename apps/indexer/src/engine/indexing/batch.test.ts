import type { RawLog } from '@invictus/chains';
import { createChainId } from '@invictus/core';
import { revisionOf } from '@invictus/data';
import { encodeAbiParameters, encodeEventTopics, type Hex, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  defineChain,
  defineConfig,
  defineProtocol,
  defineVariant,
  factory,
  finality,
  follow,
  identity,
  time,
  type Variant,
} from '../define.ts';
import { buildRegistry } from '../registry.ts';
import { createRejected } from '../sources/rejected.ts';
import { createSnapshot } from '../sources/snapshot.ts';
import { createSources, type Verdict } from '../sources/verify.ts';
import { indexBatch, pairKey, seedSnapshot } from './batch.ts';
import { createBatchContext } from './context.ts';

const chainId = createChainId('eip155:4663');
const FACTORY = '0x00000000000000000000000000000000000000f1';
const POOL = '0x00000000000000000000000000000000000000a1';
const LOOKALIKE = '0x00000000000000000000000000000000000000b2';

const factoryAbi = parseAbi(['event PoolCreated(address indexed token0, address pool)']);
const poolAbi = parseAbi(['event Swap(address indexed sender, int256 amount0, int256 amount1)']);

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const poolCreated = (block: number, logIndex: number, pool: string): RawLog => ({
  address: FACTORY,
  topics: encodeEventTopics({ abi: factoryAbi, eventName: 'PoolCreated', args: { token0: FACTORY } }) as string[],
  data: encodeAbiParameters([{ type: 'address' }], [pool as Hex]),
  blockNumber: `0x${block.toString(16)}`,
  blockHash: hash(block),
  transactionHash: hash(900 + logIndex),
  transactionIndex: '0x0',
  logIndex: `0x${logIndex.toString(16)}`,
});
const swap = (emitter: string, block: number, logIndex: number, amount0 = 5n): RawLog => ({
  address: emitter,
  topics: encodeEventTopics({ abi: poolAbi, eventName: 'Swap', args: { sender: FACTORY } }) as string[],
  data: encodeAbiParameters([{ type: 'int256' }, { type: 'int256' }], [amount0, -3n]),
  blockNumber: `0x${block.toString(16)}`,
  blockHash: hash(block),
  transactionHash: hash(900 + logIndex),
  transactionIndex: '0x0',
  logIndex: `0x${logIndex.toString(16)}`,
});

const variant = defineVariant({
  name: 'toy',
  family: 'tick',
  sources: {
    Factory: { role: 'factory', abi: factoryAbi },
    Pool: {
      role: 'pool',
      abi: poolAbi,
      address: factory({ source: 'Factory', event: 'PoolCreated', parameter: 'pool' }),
    },
  },
  deployments: [{ chain: chainId, role: 'Factory', address: FACTORY }],
  handlers: {
    'Factory:PoolCreated': ({ event, context }) => {
      context.pools.add(String(event.args.pool).toLowerCase(), {
        token0: { kind: 'address', value: '0x1' },
        token1: { kind: 'address', value: '0x2' },
        feePpb: 3000n,
        tickSpacing: 60,
      });
    },
    'Pool:Swap': ({ event, context }) => {
      const pool = context.pools.get(event.pool);
      pool.liquidity = (pool.liquidity ?? 0n) + 1n;
      context.events.swap({
        amount0: event.args.amount0,
        amount1: event.args.amount1,
        sqrtPrice: 1n,
        tick: 0,
        liquidity: pool.liquidity,
        feePpb: pool.feePpb,
        sender: event.args.sender,
      });
    },
  },
});

function setup(verdict: Verdict = 'foreign', selectedVariant = variant) {
  const registry = buildRegistry(
    defineConfig({
      chains: [
        defineChain({
          id: chainId,
          follow: follow.range({ coalesceMs: 300, maxSpan: 200 }),
          finality: finality.depth({ forkBound: 4000 }),
          time: time.headerSeconds(),
          identity: identity.logIndex(),
          audit: { lag: 3 },
        }),
      ],
      protocols: [defineProtocol({ name: 'toy', variants: { toy: selectedVariant } })],
      enabled: [{ chain: chainId, protocol: 'toy', variant: 'toy' }],
    }),
  );
  const pairs = registry.pairsOf(chainId);
  const snapshot = createSnapshot();
  seedSnapshot(pairs, snapshot);
  const asked: string[][] = [];
  const entry = { pair: pairKey(pairs[0] as (typeof pairs)[number]), source: 'Pool' };
  const sources = createSources({
    snapshot,
    rejected: createRejected({ cap: 10, ttlMs: 1000 }),
    candidates: [
      {
        entry,
        verify: async (a) => {
          asked.push([...a]);
          return a.map(() => verdict);
        },
      },
    ],
    batch: 100,
    concurrency: 1,
    queue: 1,
    now: () => 0,
  });
  const batch = createBatchContext(chainId, new Map());
  const run = (logs: RawLog[]) => indexBatch({ pairs, snapshot, sources, batch, logs, timeMsOf: (b) => b * 1000 });
  return { run, batch, asked, snapshot };
}

describe('indexBatch', () => {
  it('applies a creation before the swap of the same block, whatever order the logs arrive in (P7)', async () => {
    const { run, batch, asked } = setup();
    const quarantined = await run([swap(POOL, 7, 4), poolCreated(7, 2, POOL)]);
    expect(quarantined).toEqual([]);
    expect(asked).toEqual([]);
    const output = batch.output();
    expect(output.registered.map((r) => r.pool)).toEqual([POOL]);
    expect(output.swaps).toHaveLength(1);
    expect(output.swaps[0]).toMatchObject({ pool: POOL, amount0: 5n, amount1: -3n, liquidity: 1n });
    expect(output.swaps[0]?.event).toMatchObject({ block: 7, logIndex: 4, timeMs: 7000, revision: revisionOf(7, 4) });
  });

  it('filters children before discovery and registration while preserving accepted swaps', async () => {
    const selected: Variant = {
      ...variant,
      sources: {
        ...variant.sources,
        Pool: {
          ...(variant.sources.Pool as NonNullable<typeof variant.sources.Pool>),
          acceptCreated: async (args) => args.map((event) => String(event.pool).toLowerCase() === POOL),
        },
      },
    };
    const { run, batch, snapshot } = setup('foreign', selected);
    await run([poolCreated(7, 0, LOOKALIKE), swap(LOOKALIKE, 7, 1), poolCreated(7, 2, POOL), swap(POOL, 7, 3)]);
    expect(snapshot.get(LOOKALIKE)).toBeUndefined();
    expect(batch.output().registered.map((entry) => entry.pool)).toEqual([POOL]);
    expect(batch.output().swaps.map((entry) => entry.pool)).toEqual([POOL]);
  });

  it('runs handlers in revision order', async () => {
    const { run, batch } = setup();
    await run([swap(POOL, 9, 1, 30n), poolCreated(7, 0, POOL), swap(POOL, 8, 3, 20n), swap(POOL, 8, 2, 10n)]);
    expect(batch.output().swaps.map((s) => s.amount0)).toEqual([10n, 20n, 30n]);
  });

  it('skips a lookalike that emits a real signature and asks the chain once (P1)', async () => {
    const { run, batch, asked } = setup('foreign');
    await run([swap(LOOKALIKE, 7, 1), swap(LOOKALIKE, 7, 2)]);
    expect(batch.output().swaps).toEqual([]);
    expect(asked).toEqual([[LOOKALIKE]]);
  });

  it('keeps the batch going past a log that does not decode (P10)', async () => {
    const { run, batch } = setup();
    const broken = { ...swap(POOL, 7, 5), data: '0x1234' };
    const quarantined = await run([poolCreated(7, 0, POOL), broken, swap(POOL, 7, 6)]);
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0]).toMatchObject({ reason: 'malformed-data', key: `${hash(7)}:5` });
    expect(batch.output().swaps).toHaveLength(1);
  });

  it('quarantines a factory event before dispatch or adding any child when an address is invalid', async () => {
    const abi = parseAbi(['event PoolCreated(address pool, uint256 invalidChild)']);
    const invalidVariant = defineVariant({
      ...variant,
      sources: {
        Factory: { role: 'factory', abi },
        Pool: variant.sources.Pool as NonNullable<typeof variant.sources.Pool>,
        InvalidPool: {
          role: 'pool',
          abi: poolAbi,
          address: factory({ source: 'Factory', event: 'PoolCreated', parameter: 'invalidChild' }),
        },
      },
      handlers: {
        'Factory:PoolCreated': ({ event, context }) => {
          context.pools.add(event.args.pool, {
            token0: { kind: 'address', value: '0x1' },
            token1: { kind: 'address', value: '0x2' },
            feePpb: 3000n,
            tickSpacing: 60,
          });
        },
      },
    });
    const { run, batch, snapshot } = setup('foreign', invalidVariant);
    const log: RawLog = {
      ...poolCreated(7, 2, POOL),
      topics: encodeEventTopics({ abi, eventName: 'PoolCreated' }) as string[],
      data: encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [POOL, 5n]),
    };

    expect(await run([log])).toEqual([
      { key: `${hash(7)}:2`, reason: 'malformed-data', message: 'invalidChild is not an address', raw: log },
    ]);
    expect(batch.output().registered).toEqual([]);
    expect(snapshot.get(POOL)).toBeUndefined();
  });

  it('stops the batch when a handler reads a pool nobody loaded', async () => {
    const { run } = setup('ours');
    await expect(run([swap(LOOKALIKE, 7, 1)])).rejects.toThrow('was not loaded or registered');
  });

  it('refuses a handler that returns a promise', async () => {
    const asyncVariant = defineVariant({ ...variant, handlers: { 'Pool:Swap': (async () => {}) as never } });
    const registry = buildRegistry(
      defineConfig({
        chains: [
          defineChain({
            id: chainId,
            follow: follow.range({ coalesceMs: 300, maxSpan: 200 }),
            finality: finality.depth({ forkBound: 4000 }),
            time: time.headerSeconds(),
            identity: identity.logIndex(),
            audit: { lag: 3 },
          }),
        ],
        protocols: [defineProtocol({ name: 'toy', variants: { toy: asyncVariant } })],
        enabled: [{ chain: chainId, protocol: 'toy', variant: 'toy' }],
      }),
    );
    const pairs = registry.pairsOf(chainId);
    const snapshot = createSnapshot();
    seedSnapshot(pairs, snapshot);
    snapshot.add(POOL, { pair: pairKey(pairs[0] as (typeof pairs)[number]), source: 'Pool' });
    const sources = createSources({
      snapshot,
      rejected: createRejected({ cap: 1, ttlMs: 1 }),
      candidates: [],
      batch: 1,
      concurrency: 1,
      queue: 0,
      now: () => 0,
    });
    await expect(
      indexBatch({
        pairs,
        snapshot,
        sources,
        batch: createBatchContext(chainId, new Map()),
        logs: [swap(POOL, 1, 1)],
        timeMsOf: () => 0,
      }),
    ).rejects.toThrow('synchronous');
  });
});
