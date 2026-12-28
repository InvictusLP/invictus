import type { SignatureInfo, SolanaTransaction } from '@invictus/chains';
import { extractSwaps, type RefusedSwap, type SolanaPool, type SolanaSwap } from './swaps.ts';

/** The reads a swap source makes; the composition root binds them to the Solana transport. */
export type SwapReads = Readonly<{
  /** Newest first; `before` starts after that signature, excluded. */
  signatures: (
    address: string,
    options: { limit: number; before?: string; minContextSlot?: number },
  ) => Promise<readonly SignatureInfo[]>;
  /** `null` when the node does not have the transaction yet. */
  transaction: (
    signature: string,
    requiredData: 'logs' | 'inner',
    expected: Pick<SignatureInfo, 'slot' | 'failed'>,
  ) => Promise<SolanaTransaction | null>;
  block: (slot: number) => Promise<Readonly<{ hash: Uint8Array; blockTime: number | null }> | null>;
}>;

/** A swap with where and when it happened, as the store takes it. */
type TimedSwap = SolanaSwap & Readonly<{ blockHash: Uint8Array; timeMs: number }>;

export type CompletedSignature = Readonly<{ signature: string; slot: number }>;

type Polled = Readonly<{
  /** Oldest first, in the order a replay of the same slots gives. */
  swaps: readonly TimedSwap[];
  refused: readonly RefusedSwap[];
  /** Present only when a new prefix was fully handled. */
  advance?: CompletedSignature;
  /** The scan could not establish continuity with the previous cursor. */
  gap: boolean;
  /** RPC calls this poll made, for the cost of a pool. */
  calls: number;
  /** A transaction or its block metadata is unavailable; keep this pool eligible for another read. */
  pending?: boolean;
}>;

/**
 * Where a pool's swaps come from. This one polls `getSignaturesForAddress` and reads each new transaction; a stream
 * can replace it by implementing the same function.
 */
export type SwapSource = (pool: SolanaPool, cursor: string | undefined, minContextSlot?: number) => Promise<Polled>;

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
 * Polls a pool's history newest first and requires the saved cursor in the bounded scan. A pool without a cursor
 * starts from one page. Only then read each new successful transaction oldest first. Missing transaction or block
 * metadata stops progress before the affected signature, so the next poll can retry it.
 *
 * Calls per poll and pool: one signatures read when nothing is new (a page when the pool is idle), plus one transaction
 * read per new successful transaction and one block read per slot that held a swap.
 */
export function createPollingSwapSource(options: PollingOptions): SwapSource {
  const { reads, settings } = options;
  return async (pool, cursor, minContextSlot) => {
    const { swapPage, swapPages, swapConcurrency } = settings();
    let calls = 0;
    const found: SignatureInfo[] = [];
    let before: string | undefined;
    const seen = new Set<string>();
    let previousSlot = Number.POSITIVE_INFINITY;
    let reached = cursor === undefined;
    const gap = () => ({ swaps: [], refused: [], gap: true, calls });
    // With no cursor there is no history to catch up on: one page is the start.
    const pages = cursor === undefined ? 1 : swapPages;
    for (let page = 0; page < pages; page++) {
      calls++;
      const rows = await reads.signatures(pool.key, {
        limit: swapPage,
        ...(minContextSlot !== undefined && { minContextSlot }),
        ...(before !== undefined && { before }),
      });
      for (const row of rows) {
        if (seen.has(row.signature) || row.slot > previousSlot) return gap();
        if (row.signature === cursor) {
          reached = true;
          break;
        }
        seen.add(row.signature);
        previousSlot = row.slot;
        found.push(row);
      }
      if (reached || rows.length < swapPage) break;
      before = rows.at(-1)?.signature;
    }
    if (!reached) return gap();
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
          row,
        ),
      };
    });
    const txs = new Map(fetched.map(({ row, tx }) => [row.signature, tx]));
    const blocks = new Map<number, Awaited<ReturnType<SwapReads['block']>>>();
    const swaps: TimedSwap[] = [];
    const refused: RefusedSwap[] = [];
    let advance: CompletedSignature | undefined;
    let pending = false;

    for (const row of ordered) {
      if (!row.failed) {
        const tx = txs.get(row.signature);
        if (tx == null || tx.slot !== row.slot || tx.failed) {
          pending = true;
          break;
        }

        const result = extractSwaps(pool, row.signature, tx);
        if (result.refused.length > 0) {
          refused.push(...result.refused);
          break;
        }
        if (result.swaps.length > 0) {
          if (!blocks.has(tx.slot)) {
            calls++;
            blocks.set(tx.slot, await reads.block(tx.slot));
          }
          const block = blocks.get(tx.slot);
          const seconds = block?.blockTime ?? tx.blockTime;
          if (block == null || seconds === null) {
            for (const swap of result.swaps)
              refused.push({
                signature: row.signature,
                ordinal: swap.ordinal,
                reason: 'the block has no hash or time',
              });
            pending = true;
            break;
          }
          for (const swap of result.swaps) swaps.push({ ...swap, blockHash: block.hash, timeMs: seconds * 1000 });
        }
      }
      advance = { signature: row.signature, slot: row.slot };
    }
    return { swaps, refused, ...(advance && { advance }), gap: false, calls, pending };
  };
}
