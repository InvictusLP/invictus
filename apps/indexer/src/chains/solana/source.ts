import type { SignatureInfo, SolanaTransaction } from '@invictus/chains';
import { type Extracted, extractSwaps, type RefusedSwap, type SolanaPool, type SolanaSwap } from './swaps.ts';

/** The reads a swap source makes; the composition root binds them to the Solana transport. */
export type SwapReads = Readonly<{
  /** Newest first; `before` starts after that signature and `until` stops at it, excluded. */
  signatures: (
    address: string,
    options: { limit: number; before?: string; until?: string },
  ) => Promise<readonly SignatureInfo[]>;
  /** `null` when the node does not have the transaction yet. */
  transaction: (signature: string, requiredData: 'logs' | 'inner') => Promise<SolanaTransaction | null>;
  block: (slot: number) => Promise<Readonly<{ hash: Uint8Array; blockTime: number | null }> | null>;
}>;

/** A swap with where and when it happened, as the store takes it. */
type TimedSwap = SolanaSwap & Readonly<{ blockHash: Uint8Array; timeMs: number }>;

type Polled = Readonly<{
  /** Oldest first, in the order a replay of the same slots gives. */
  swaps: readonly TimedSwap[];
  refused: readonly RefusedSwap[];
  /** The newest signature fully handled: the next poll asks for what comes after it. */
  cursor: string | undefined;
  /**
   * True when more new signatures were found than the pages allow: the oldest of them were not read. It is reported so
   * a history read repairs the range; nothing is dropped without this flag.
   */
  gap: boolean;
  /** RPC calls this poll made, for the cost of a pool. */
  calls: number;
}>;

/**
 * Where a pool's swaps come from. This one polls `getSignaturesForAddress` and reads each new transaction; a stream
 * can replace it by implementing the same function.
 */
export type SwapSource = (pool: SolanaPool, cursor: string | undefined) => Promise<Polled>;

export type PollingOptions = Readonly<{
  reads: SwapReads;
  settings: () => Readonly<{ swapPage: number; swapPages: number; swapConcurrency: number }>;
}>;

/** Runs `task` over `items` with at most `limit` running, answering in the order of `items`. */
async function mapLimited<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (let at = next++; at < items.length; at = next++) out[at] = await task(items[at] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Polls a pool's history: new signatures after the cursor (at most `swapPages` pages of `swapPage`, newest first), then
 * each successful transaction oldest first. A transaction the node does not have yet ends the poll there, so the
 * cursor stops before it and the next poll retries it; the cursor never moves past a swap that was not read.
 *
 * Calls per poll and pool: one signatures read when nothing is new (a page when the pool is idle), plus one transaction
 * read per new successful transaction and one block read per slot that held a swap.
 */
export function createPollingSwapSource(options: PollingOptions): SwapSource {
  const { reads, settings } = options;
  return async (pool, cursor) => {
    const { swapPage, swapPages, swapConcurrency } = settings();
    let calls = 0;
    const found: SignatureInfo[] = [];
    let before: string | undefined;
    let reached = false;
    // With no cursor there is no history to catch up on: one page is the start.
    const pages = cursor === undefined ? 1 : swapPages;
    for (let page = 0; page < pages && !reached; page++) {
      calls++;
      const rows = await reads.signatures(pool.key, {
        limit: swapPage,
        ...(before !== undefined && { before }),
        ...(cursor !== undefined && { until: cursor }),
      });
      found.push(...rows);
      reached = rows.length < swapPage;
      before = rows.at(-1)?.signature;
    }
    const gap = !reached && cursor !== undefined;
    // Oldest first; a failed transaction changes no pool, so it is skipped but still moves the cursor.
    const ordered = [...found].reverse();
    const wanted = ordered.filter((row) => !row.failed);
    const fetched = await mapLimited(wanted, swapConcurrency, async (row) => {
      calls++;
      return {
        row,
        tx: await reads.transaction(
          row.signature,
          pool.variant === 'dlmm' || pool.variant === 'damm' ? 'inner' : 'logs',
        ),
      };
    });
    const txs = new Map<string, SolanaTransaction>();
    let stopAt: string | undefined;
    for (const { row, tx } of fetched) {
      if (tx === null) {
        stopAt = row.signature;
        break;
      }
      txs.set(row.signature, tx);
    }
    const handled =
      stopAt === undefined
        ? ordered
        : ordered.slice(
            0,
            ordered.findIndex((r) => r.signature === stopAt),
          );
    const extracted: { signature: string; result: Extracted }[] = [];
    for (const row of handled) {
      const tx = txs.get(row.signature);
      if (tx !== undefined) extracted.push({ signature: row.signature, result: extractSwaps(pool, row.signature, tx) });
    }
    const slots = [...new Set(extracted.flatMap(({ result }) => result.swaps.map((swap) => swap.slot)))];
    const blocks = new Map<number, Awaited<ReturnType<SwapReads['block']>>>();
    for (const slot of slots) {
      calls++;
      blocks.set(slot, await reads.block(slot));
    }
    const swaps: TimedSwap[] = [];
    const refused: RefusedSwap[] = extracted.flatMap(({ result }) => result.refused);
    let retryAt: string | undefined;
    for (const { result } of extracted)
      for (const swap of result.swaps) {
        const block = blocks.get(swap.slot);
        const seconds = block?.blockTime ?? txs.get(swap.signature)?.blockTime ?? null;
        if (block == null || seconds === null) {
          // No hash or time means the row cannot be keyed: report it, never invent either.
          retryAt ??= swap.signature;
          refused.push({ signature: swap.signature, ordinal: swap.ordinal, reason: 'the block has no hash or time' });
          continue;
        }
        swaps.push({ ...swap, blockHash: block.hash, timeMs: seconds * 1000 });
      }
    const complete =
      retryAt === undefined
        ? handled
        : handled.slice(
            0,
            handled.findIndex((row) => row.signature === retryAt),
          );
    const pending = new Set(complete.map((row) => row.signature));
    return {
      swaps: swaps.filter((swap) => pending.has(swap.signature)),
      refused,
      cursor: complete.at(-1)?.signature ?? cursor,
      gap,
      calls,
    };
  };
}
