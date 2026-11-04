import type { ChainId } from '@invictus/core';
import type { Context, PoolDraft, PoolInfo, SwapFields } from '../define.ts';
import type { IndexedEvent } from './decode.ts';

/** A swap with where and when it happened. */
export type SwapEvent = Readonly<SwapFields & { pool: string; event: IndexedEvent }>;

type RegisteredPool = Readonly<{ pool: string; info: PoolInfo; block: number }>;

/** What one batch produced, to be flushed in one transaction. */
export type TouchedPool = Readonly<{ draft: PoolDraft; revision: bigint; block: number; timeMs: number }>;

export type BatchOutput = Readonly<{
  swaps: readonly SwapEvent[];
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

const empty = (): PoolDraft => ({ sqrtPrice: null, tick: null, liquidity: null, feePpb: null, extra: {} });

/**
 * The buffers of one batch. `loaded` holds the draft of every pool the batch may touch, read before it ran, so no
 * handler waits. A pool created in the batch is registered with an empty draft.
 */
export function createBatchContext(chain: ChainId, loaded: ReadonlyMap<string, PoolDraft>): BatchContext {
  const drafts = new Map(loaded);
  const touched = new Map<string, TouchedPool>();
  const swaps: SwapEvent[] = [];
  const registered: RegisteredPool[] = [];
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
        if (drafts.has(pool)) throw new Error(`pool ${pool} is registered twice`);
        const draft = { ...empty(), feePpb: info.feePpb, extra: { ...info.extra } };
        drafts.set(pool, draft);
        touch(pool, draft);
        registered.push({ pool, info, block: entered().event.block });
        return draft;
      },
    },
    events: {
      swap(fields) {
        const { event, pool } = entered();
        swaps.push({ ...fields, pool, event });
      },
    },
  };

  return {
    context,
    enter: (event, pool) => {
      current = { event, pool };
    },
    output: () => ({ swaps, registered, touched }),
  };
}
