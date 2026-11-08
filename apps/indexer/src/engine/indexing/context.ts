import type { ChainId } from '@invictus/core';
import {
  type Context,
  emptyDraft,
  type LiquidityFields,
  type PoolDraft,
  type PoolInfo,
  type SwapFields,
} from '../define.ts';
import type { IndexedEvent } from './decode.ts';

/** A swap with where and when it happened. */
export type SwapEvent = Readonly<SwapFields & { pool: string; event: IndexedEvent }>;

/** A liquidity change with where it happened. */
export type LiquidityEvent = Readonly<LiquidityFields & { pool: string; event: IndexedEvent }>;

/** A pool a creation event announced, with the event that did. */
export type RegisteredPool = Readonly<{ pool: string; info: PoolInfo; event: IndexedEvent }>;

/** What one batch produced, to be flushed in one transaction. */
type TouchedPool = Readonly<{ draft: PoolDraft; revision: bigint; block: number; timeMs: number }>;

export type BatchOutput = Readonly<{
  reserves?: readonly Readonly<{ pool: string; event: IndexedEvent; reserve0: bigint; reserve1: bigint }>[];
  swaps: readonly SwapEvent[];
  /** Swaps the handlers could not emit because pool metadata was unavailable. */
  skippedSwaps?: number;
  liquidity: readonly LiquidityEvent[];
  registered: readonly RegisteredPool[];
  /** Every pool the batch touched: its draft after the batch and the last event that touched it. */
  touched: ReadonlyMap<string, TouchedPool>;
}>;

export type BatchContext = Readonly<{
  context: Context;
  /** The event the handlers run for now; set by dispatch before each handler. */
  enter(event: IndexedEvent, pool: string): void;
  output(): BatchOutput;
}>;

/**
 * The buffers of one batch. `loaded` holds the draft of every pool the batch may touch, read before it ran, so no
 * handler waits. A pool created in the batch is registered with an empty draft.
 */
export function createBatchContext(chain: ChainId, loaded: ReadonlyMap<string, PoolDraft>): BatchContext {
  const drafts = new Map(loaded);
  const touched = new Map<string, TouchedPool>();
  const reserves: NonNullable<BatchOutput['reserves']>[number][] = [];
  const swaps: SwapEvent[] = [];
  let skippedSwaps = 0;
  const liquidity: LiquidityEvent[] = [];
  const registered: RegisteredPool[] = [];
  const added = new Set<string>();
  let current: { event: IndexedEvent; pool: string } | undefined;

  const entered = () => {
    if (current === undefined) throw new Error('a handler ran outside dispatch');
    return current;
  };

  const touch = (pool: string, draft: PoolDraft) => {
    const { event } = entered();
    touched.set(pool, { draft, revision: event.revision, block: event.block, timeMs: event.timeMs });
  };

  const context: Context = {
    chain,
    pools: {
      get(pool) {
        const draft = drafts.get(pool);
        if (draft === undefined) throw new Error(`pool ${pool} was not loaded or registered`);
        touch(pool, draft);
        return draft;
      },
      add(pool, info) {
        // A draft already held is a placeholder for a pool the batch had not met, or the state of a pool whose
        // creation is replayed: its creation comes before every other event of the pool, so it starts empty either way.
        if (added.has(pool)) throw new Error(`pool ${pool} is registered twice`);
        added.add(pool);
        const draft = {
          ...emptyDraft(),
          binStep: info.binStep ?? null,
          feePpb: info.feePpb,
          extra: { ...info.extra },
        };
        drafts.set(pool, draft);
        touch(pool, draft);
        registered.push({ pool, info, event: entered().event });
        return draft;
      },
    },
    events: {
      reserves(fields) {
        const { event, pool } = entered();
        reserves.push({ ...fields, pool, event });
      },
      skipSwap() {
        entered();
        skippedSwaps++;
      },
      swap(fields) {
        const { event, pool } = entered();
        swaps.push({ ...fields, pool, event });
      },
      liquidity(fields) {
        if (fields.liquidityDelta === 0n) return;
        const { event, pool } = entered();
        liquidity.push({ ...fields, pool, event });
      },
    },
  };

  return {
    context,
    enter: (event, pool) => {
      current = { event, pool };
    },
    output: () => ({ reserves, swaps, skippedSwaps, liquidity, registered, touched }),
  };
}
