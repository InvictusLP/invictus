import type { SignatureInfo, SolanaTransaction } from '@invictus/chains';
import { raydiumCpmm } from '@invictus/protocols/tests';
import { describe, expect, it, vi } from 'vitest';
import recorded from '../../../tests/fixtures/solana-transactions.json' with { type: 'json' };
import { createPollingSwapSource, type SwapReads } from './source.ts';
import type { SolanaPool } from './swaps.ts';

const SOL = 'So11111111111111111111111111111111111111112';
const pool: SolanaPool = {
  key: raydiumCpmm.key,
  variant: 'cpmm',
  token0: SOL,
  fees: { protocolFeeRate: 120_000n, fundFeeRate: 40_000n },
};
const txOf = (variant: string, at: number): { signature: string; tx: SolanaTransaction } => {
  const row = recorded.filter((r) => r.variant === variant)[at];
  if (!row) throw new Error('no recorded transaction');
  return {
    signature: row.signature,
    tx: {
      slot: row.slot,
      blockTime: row.blockTime,
      failed: row.failed,
      logs: row.logs,
      inner: row.inner.map((i) => ({ program: i.program, data: new Uint8Array(Buffer.from(i.data, 'base64')) })),
    },
  };
};
const [first, second] = [txOf('cpmm', 0), txOf('cpmm', 1)];
// A transaction that touched the pool without swapping in it, and one that failed.
const other = txOf('clmm', 0);
const failedSignature = '5'.repeat(88);

/** The newest-first history of one pool and the reads over it, counting calls and answering like the RPC does. */
function chain(history: readonly { signature: string; tx: SolanaTransaction | null; failed?: boolean }[]) {
  const calls = { signatures: 0, transaction: 0, block: 0 };
  const newestFirst = [...history].reverse();
  const reads: SwapReads = {
    signatures: async (_address, { limit, before, until }) => {
      calls.signatures++;
      let rows = newestFirst;
      if (before !== undefined) rows = rows.slice(rows.findIndex((r) => r.signature === before) + 1);
      if (until !== undefined)
        rows = rows.slice(
          0,
          rows.findIndex((r) => r.signature === until),
        );
      // Slots fall down the list, as the RPC's do; the time is read from the block.
      return rows.slice(0, limit).map(
        (r, at): SignatureInfo => ({
          signature: r.signature,
          slot: 1_000_000 - at,
          blockTime: null,
          failed: r.failed === true,
        }),
      );
    },
    transaction: async (signature) => {
      calls.transaction++;
      return history.find((r) => r.signature === signature)?.tx ?? null;
    },
    block: async (slot) => {
      calls.block++;
      return { hash: new Uint8Array(32).fill(slot % 251), blockTime: 1_700_000_000 };
    },
  };
  return { reads, calls };
}

const settings = () => ({ swapPage: 100, swapPages: 3, swapConcurrency: 2 });

describe('createPollingSwapSource', () => {
  it.each(['dlmm', 'damm', 'cpmm', 'clmm'] as const)('requests the event source needed by %s', async (variant) => {
    const row = txOf('cpmm', 0);
    const { reads } = chain([row]);
    const transaction = vi.fn(reads.transaction);
    const source = createPollingSwapSource({
      reads: { ...reads, transaction },
      settings: () => ({ swapPage: 10, swapPages: 1, swapConcurrency: 1 }),
    });
    await source({ ...pool, variant }, undefined);
    expect(transaction).toHaveBeenCalledWith(
      row.signature,
      variant === 'dlmm' || variant === 'damm' ? 'inner' : 'logs',
    );
  });

  const history = [
    { signature: other.signature, tx: other.tx },
    { signature: failedSignature, tx: null, failed: true },
    { signature: first.signature, tx: first.tx },
    { signature: second.signature, tx: second.tx },
  ];

  it('passes the observed slot to every finalized signatures page', async () => {
    const asked: unknown[] = [];
    const { reads } = chain(history);
    const signatures = reads.signatures;
    const source = createPollingSwapSource({
      settings,
      reads: {
        ...reads,
        signatures: async (address, options) => {
          asked.push(options);
          return signatures(address, options);
        },
      },
    });
    await source(pool, undefined, 123);
    expect(asked).toEqual([expect.objectContaining({ minContextSlot: 123 })]);
  });

  it('reads the swaps oldest first, skips the failed and the unrelated, and moves the cursor to the newest', async () => {
    const { reads, calls } = chain(history);
    const polled = await createPollingSwapSource({ reads, settings })(pool, undefined);
    expect(polled.swaps.map((s) => s.signature)).toEqual([first.signature, second.signature]);
    expect(polled.refused).toEqual([]);
    expect(polled.cursor).toBe(second.signature);
    expect(polled.gap).toBe(false);
    // One page, three successful transactions (the failed one is not read) and one block read per swap's slot.
    expect(calls).toEqual({ signatures: 1, transaction: 3, block: 2 });
    expect(polled.calls).toBe(6);
    expect(polled.swaps[0]).toMatchObject({ timeMs: 1_700_000_000_000, blockHash: expect.any(Uint8Array) });
  });

  it('asks only for what is new and costs one call when nothing is', async () => {
    const { reads, calls } = chain(history);
    const source = createPollingSwapSource({ reads, settings });
    const polled = await source(pool, second.signature);
    expect(polled).toMatchObject({ swaps: [], refused: [], cursor: second.signature, gap: false, calls: 1 });
    expect(calls).toEqual({ signatures: 1, transaction: 0, block: 0 });
  });

  it('gives the same swaps polled all at once, one signature at a time, or replayed from a cursor', async () => {
    const { reads } = chain(history);
    const source = createPollingSwapSource({ reads, settings });
    const once = await source(pool, undefined);
    // The live run: the history grows one signature at a time and each poll continues from the last cursor.
    const live = [];
    let cursor: string | undefined;
    for (let length = 1; length <= history.length; length++) {
      const grown = chain(history.slice(0, length));
      const step = await createPollingSwapSource({ reads: grown.reads, settings })(pool, cursor);
      live.push(...step.swaps);
      cursor = step.cursor;
    }
    expect(live).toEqual(once.swaps);
    expect(cursor).toBe(once.cursor);
    const again = await source(pool, undefined);
    expect(again.swaps).toEqual(once.swaps);
  });

  it('stops before a transaction the node does not have yet and retries it next poll', async () => {
    const lagging = [...history.slice(0, 3), { signature: second.signature, tx: null }];
    const polled = await createPollingSwapSource({ reads: chain(lagging).reads, settings })(pool, undefined);
    expect(polled.swaps.map((s) => s.signature)).toEqual([first.signature]);
    expect(polled.cursor).toBe(first.signature);
    expect(polled.pending).toBe(true);
    const caught = await createPollingSwapSource({ reads: chain(history).reads, settings })(pool, polled.cursor);
    expect(caught.swaps.map((s) => s.signature)).toEqual([second.signature]);
    expect(caught.pending).toBe(false);
  });

  it('reports a gap when more is new than the pages allow, and reads no more than the pages', async () => {
    const { reads, calls } = chain(history);
    const small = () => ({ swapPage: 1, swapPages: 2, swapConcurrency: 1 });
    const polled = await createPollingSwapSource({ reads, settings: small })(pool, 'older-than-all');
    expect(polled.gap).toBe(true);
    expect(calls.signatures).toBe(2);
    expect(polled.cursor).toBe(second.signature);
  });

  it('holds the cursor before a missing block even when a later swap is ready', async () => {
    const { reads } = chain(history);
    let available = false;
    const source = createPollingSwapSource({
      reads: {
        ...reads,
        block: async (slot) => (!available && slot === first.tx.slot ? null : reads.block(slot)),
      },
      settings,
    });

    const held = await source(pool, other.signature);
    expect(held).toMatchObject({
      swaps: [],
      refused: [{ signature: first.signature, ordinal: 0, reason: 'the block has no hash or time' }],
      cursor: failedSignature,
      pending: true,
    });

    available = true;
    const recovered = await source(pool, held.cursor);
    expect(recovered.swaps.map((swap) => swap.signature)).toEqual([first.signature, second.signature]);
    expect(recovered).toMatchObject({ cursor: second.signature, pending: false });
  });

  it('uses the transaction time when the block has none and holds when neither has a time', async () => {
    const { reads } = chain([first]);
    let blockTime: number | null = null;
    const hash = new Uint8Array(32).fill(1);
    const source = createPollingSwapSource({
      reads: {
        ...reads,
        transaction: async () => ({ ...first.tx, blockTime }),
        block: async () => ({ hash, blockTime: null }),
      },
      settings,
    });

    const held = await source(pool, undefined);
    expect(held).toMatchObject({ swaps: [], cursor: undefined, pending: true });
    blockTime = 1_700_000_000;
    const recovered = await source(pool, held.cursor);
    expect(recovered).toMatchObject({ cursor: first.signature, pending: false });
    expect(recovered.swaps).toMatchObject([{ blockHash: hash, timeMs: 1_700_000_000_000 }]);
  });

  it('reports a swap whose block has no hash instead of keying it with an invented one', async () => {
    const { reads } = chain(history);
    const noBlock: SwapReads = { ...reads, block: async () => null };
    const polled = await createPollingSwapSource({ reads: noBlock, settings })(pool, undefined);
    expect(polled.swaps).toEqual([]);
    expect(polled.refused).toEqual([
      { signature: first.signature, ordinal: 0, reason: 'the block has no hash or time' },
    ]);
  });
});
