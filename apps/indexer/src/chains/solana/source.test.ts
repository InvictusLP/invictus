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
const unrelated = txOf('clmm', 0);
const other = { ...unrelated, tx: { ...unrelated.tx, slot: first.tx.slot - 2 } };
const failedSignature = '5'.repeat(88);
const failedSlot = first.tx.slot - 1;

/** The newest-first history of one pool and the reads over it, counting calls and answering like the RPC does. */
function chain(
  history: readonly { signature: string; tx: SolanaTransaction | null; slot?: number; failed?: boolean }[],
) {
  const calls = { signatures: 0, transaction: 0, block: 0 };
  const newestFirst = [...history].reverse();
  const reads: SwapReads = {
    signatures: async (_address, { limit, before }) => {
      calls.signatures++;
      const rows =
        before === undefined
          ? newestFirst
          : newestFirst.slice(newestFirst.findIndex((r) => r.signature === before) + 1);
      // Slots fall down the list, as the RPC's do; the time is read from the block.
      return rows.slice(0, limit).map(
        (r): SignatureInfo => ({
          signature: r.signature,
          slot: r.slot ?? r.tx?.slot ?? -1,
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
      expect.objectContaining({ signature: row.signature, slot: row.tx.slot, failed: false }),
    );
  });

  const history = [
    { signature: other.signature, tx: other.tx },
    { signature: failedSignature, tx: null, slot: failedSlot, failed: true },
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
    expect(polled.advance).toEqual({ signature: second.signature, slot: second.tx.slot });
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
    expect(polled).toMatchObject({ swaps: [], refused: [], gap: false, calls: 1 });
    expect(polled.advance).toBeUndefined();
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
      cursor = step.advance?.signature ?? cursor;
    }
    expect(live).toEqual(once.swaps);
    expect(cursor).toBe(once.advance?.signature);
    const again = await source(pool, undefined);
    expect(again.swaps).toEqual(once.swaps);
  });

  it('stops before a transaction the node does not have yet and retries it next poll', async () => {
    const lagging = [...history.slice(0, 3), { signature: second.signature, tx: null, slot: second.tx.slot }];
    const polled = await createPollingSwapSource({ reads: chain(lagging).reads, settings })(pool, undefined);
    expect(polled.swaps.map((s) => s.signature)).toEqual([first.signature]);
    expect(polled.advance).toEqual({ signature: first.signature, slot: first.tx.slot });
    expect(polled.pending).toBe(true);
    const caught = await createPollingSwapSource({ reads: chain(history).reads, settings })(
      pool,
      polled.advance?.signature,
    );
    expect(caught.swaps.map((s) => s.signature)).toEqual([second.signature]);
    expect(caught.pending).toBe(false);
  });

  it('holds a capped cursor and recovers every swap when the scan reaches it', async () => {
    const { reads, calls } = chain(
      history.map((row) => ({ ...row, slot: first.tx.slot, tx: row.tx && { ...row.tx, slot: first.tx.slot } })),
    );
    let swapPages = 2;
    const source = createPollingSwapSource({
      reads,
      settings: () => ({ swapPage: 1, swapPages, swapConcurrency: 1 }),
    });
    const polled = await source(pool, other.signature);
    expect(polled).toMatchObject({ gap: true, swaps: [], calls: 2 });
    expect(calls).toEqual({ signatures: 2, transaction: 0, block: 0 });

    swapPages = 4;
    expect(polled.advance).toBeUndefined();
    const recovered = await source(pool, other.signature);
    expect(recovered.gap).toBe(false);
    expect(recovered.swaps.map((swap) => swap.signature)).toEqual([first.signature, second.signature]);
    expect(recovered.advance).toEqual({ signature: second.signature, slot: first.tx.slot });
    expect(calls).toEqual({ signatures: 6, transaction: 2, block: 1 });
  });

  it.each([{ rows: [] }, { rows: history.slice(1) }])(
    'holds the cursor when a short page lacks the anchor',
    async ({ rows }) => {
      const { reads, calls } = chain(rows);
      const polled = await createPollingSwapSource({ reads, settings })(pool, other.signature);
      expect(polled).toMatchObject({ gap: true, swaps: [], calls: 1 });
      expect(calls).toEqual({ signatures: 1, transaction: 0, block: 0 });
    },
  );

  it.each(['overlap', 'rising slot'] as const)(
    'rejects %s between pages before fetching transactions',
    async (kind) => {
      const { reads, calls } = chain(history);
      const inconsistent: SwapReads = {
        ...reads,
        signatures: async (address, options) => {
          if (kind === 'overlap') return reads.signatures(address, { limit: options.limit });
          const rows = await reads.signatures(address, options);
          return options.before === undefined ? rows : rows.map((row) => ({ ...row, slot: second.tx.slot + 1 }));
        },
      };
      const small = () => ({ swapPage: 2, swapPages: 3, swapConcurrency: 1 });
      const polled = await createPollingSwapSource({ reads: inconsistent, settings: small })(pool, other.signature);
      expect(polled).toMatchObject({ gap: true, swaps: [], calls: 2 });
      expect(calls).toEqual({ signatures: 2, transaction: 0, block: 0 });
    },
  );

  it.each([{ failed: true }, { slot: first.tx.slot + 1 }])(
    'holds before a transaction that disagrees with the signature page',
    async (change) => {
      const { reads, calls } = chain(history);
      const source = createPollingSwapSource({
        reads: {
          ...reads,
          transaction: async (signature, required, expected) =>
            signature === first.signature
              ? { ...first.tx, ...change }
              : reads.transaction(signature, required, expected),
        },
        settings,
      });
      const held = await source(pool, other.signature);
      expect(held).toMatchObject({
        swaps: [],
        advance: { signature: failedSignature, slot: failedSlot },
        pending: true,
      });
      expect(calls.block).toBe(0);
    },
  );

  it('reports a refused event without committing any part of its signature', async () => {
    const { reads, calls } = chain(history);
    const source = createPollingSwapSource({ reads, settings });
    const held = await source({ ...pool, token0: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, other.signature);
    expect(held).toMatchObject({
      swaps: [],
      refused: [{ signature: first.signature }],
      advance: { signature: failedSignature, slot: failedSlot },
    });
    expect(calls.block).toBe(0);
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
      advance: { signature: failedSignature, slot: failedSlot },
      pending: true,
    });

    available = true;
    const recovered = await source(pool, held.advance?.signature);
    expect(recovered.swaps.map((swap) => swap.signature)).toEqual([first.signature, second.signature]);
    expect(recovered).toMatchObject({ advance: { signature: second.signature, slot: second.tx.slot }, pending: false });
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
    expect(held).toMatchObject({ swaps: [], pending: true });
    expect(held.advance).toBeUndefined();
    blockTime = 1_700_000_000;
    const recovered = await source(pool, held.advance?.signature);
    expect(recovered).toMatchObject({ advance: { signature: first.signature, slot: first.tx.slot }, pending: false });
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
