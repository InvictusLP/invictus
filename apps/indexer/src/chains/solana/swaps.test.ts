import type { SolanaTransaction } from '@invictus/chains';
import { raydium } from '@invictus/protocols';
import {
  meteoraDammSwaps,
  meteoraSwaps,
  raydiumClmmSwaps,
  raydiumCpmm,
  raydiumCpmmSwaps,
} from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import recorded from '../../../tests/fixtures/solana-transactions.json' with { type: 'json' };
import { extractSwaps, type SolanaPool } from './swaps.ts';

const transactions = recorded.map((row) => ({
  variant: row.variant,
  signature: row.signature,
  tx: {
    slot: row.slot,
    blockTime: row.blockTime,
    failed: row.failed,
    logs: row.logs,
    inner: row.inner.map((i) => ({ program: i.program, data: new Uint8Array(Buffer.from(i.data, 'base64')) })),
  } satisfies SolanaTransaction,
}));
const of = (signature: string) => {
  const found = transactions.find((row) => row.signature === signature);
  if (!found) throw new Error(`no recorded transaction ${signature}`);
  return found.tx;
};
const SOL = 'So11111111111111111111111111111111111111112';
const dlmmEvent = (signature: string) => {
  const found = meteoraSwaps.find((swap) => swap.signature === signature);
  if (!found) throw new Error('no event');
  return found;
};

// What each swap moved is read from fixtures recorded apart from the events: the program's own swap events of the
// protocol tests and the vault movements of each transaction.
describe('extractSwaps on recorded transactions', () => {
  it.each(['dlmm', 'damm', 'cpmm', 'clmm'] as const)('refuses unavailable event data for %s', (variant) => {
    const tx = transactions.find((row) => row.variant === variant)?.tx;
    if (!tx) throw new Error('no fixture');
    const pool: SolanaPool = { key: SOL, variant, token0: SOL };
    const missing = variant === 'dlmm' || variant === 'damm' ? { inner: null } : { logs: null };
    expect(() => extractSwaps(pool, 'signature', { ...tx, ...missing })).toThrow('unavailable');
    expect(extractSwaps(pool, 'signature', { ...tx, ...missing, failed: true })).toEqual({ swaps: [], refused: [] });
  });

  it('reads a DLMM swap that buys token X (pool receives Y)', () => {
    const e = dlmmEvent(transactions[0]?.signature ?? '');
    const pool: SolanaPool = { key: e.pool, variant: 'dlmm', token0: SOL };
    const { swaps, refused } = extractSwaps(pool, e.signature, of(e.signature));
    expect(refused).toEqual([]);
    expect(swaps).toEqual([
      {
        pool: e.pool,
        signature: e.signature,
        slot: e.slot,
        ordinal: 0,
        amount0: -BigInt(e.amountOut),
        amount1: BigInt(e.amountIn),
        feePpb: BigInt(e.feeRate),
        sender: expect.any(String),
        sqrtPrice: null,
        tick: null,
        liquidity: null,
        activeBinId: e.endBinId,
        reserve0: null,
        reserve1: null,
      },
    ]);
  });

  it('reads a DLMM swap that sells token X (pool receives X)', () => {
    const e = dlmmEvent(transactions[1]?.signature ?? '');
    expect(e.swapForY).toBe(true);
    const { swaps } = extractSwaps({ key: e.pool, variant: 'dlmm', token0: SOL }, e.signature, of(e.signature));
    expect(swaps).toMatchObject([{ amount0: BigInt(e.amountIn), amount1: -BigInt(e.amountOut) }]);
  });

  it.each([2, 3])('reads a CPMM swap, token 1 in or token 0 in (#%i)', (at) => {
    const signature = transactions[at]?.signature ?? '';
    const e = raydiumCpmmSwaps.find((swap) => swap.signature === signature);
    if (!e) throw new Error('no event');
    const pool: SolanaPool = {
      key: raydiumCpmm.key,
      variant: 'cpmm',
      token0: SOL,
      fees: { protocolFeeRate: 120_000n, fundFeeRate: 40_000n },
    };
    const { swaps } = extractSwaps(pool, signature, of(signature));
    const zeroForOne = e.inputMint === SOL;
    expect(swaps).toEqual([
      expect.objectContaining({
        amount0: zeroForOne ? BigInt(e.inputAmount) : -BigInt(e.outputAmount),
        amount1: zeroForOne ? -BigInt(e.outputAmount) : BigInt(e.inputAmount),
        feePpb: null,
        sqrtPrice: null,
      }),
    ]);
  });

  it('reads a DAMM v2 swap with the referral account paid from the output vault', () => {
    const e = meteoraDammSwaps.swaps[0];
    if (!e) throw new Error('no swap');
    const { swaps } = extractSwaps(
      { key: meteoraDammSwaps.pool, variant: 'damm', token0: SOL },
      e.signature,
      of(e.signature),
    );
    expect(e.aToB).toBe(true);
    expect(swaps).toEqual([
      expect.objectContaining({ amount0: e.amountIn, amount1: -e.vaultOut, sqrtPrice: e.afterSqrtPrice }),
    ]);
  });

  it('reads a CLMM swap with the pool state it left', () => {
    const e = raydiumClmmSwaps.swaps[0];
    if (!e) throw new Error('no swap');
    expect(e.zeroForOne).toBe(false);
    const { swaps } = extractSwaps(
      { key: raydiumClmmSwaps.pool, variant: 'clmm', token0: SOL },
      e.signature,
      of(e.signature),
    );
    expect(swaps).toEqual([
      expect.objectContaining({
        amount0: -e.amountOut,
        amount1: e.amountIn,
        sqrtPrice: e.after.sqrtPriceX64,
        tick: e.after.tickCurrent,
        liquidity: e.after.liquidity,
      }),
    ]);
  });

  describe.each(['cpmm', 'clmm'] as const)('%s truncated logs', (variant) => {
    const address = raydium.raydiumPrograms.find((candidate) => candidate.variant === variant)?.address;
    const recorded = transactions.find((row) => row.variant === variant);
    if (!address || !recorded) throw new Error('no recorded Raydium transaction');
    const { signature, tx } = recorded;
    const pool: SolanaPool = {
      key: variant === 'cpmm' ? raydiumCpmm.key : raydiumClmmSwaps.pool,
      variant,
      token0: SOL,
    };

    it.each(['before event', 'before invoke', 'after event'] as const)('refuses truncation %s', (where) => {
      const invoke = tx.logs.findIndex((line) => line.startsWith(`Program ${address} invoke [`));
      const event = tx.logs.findIndex((line, i) => i > invoke && line.startsWith('Program data: '));
      expect(invoke).toBeGreaterThanOrEqual(0);
      expect(event).toBeGreaterThan(invoke);
      const end = where === 'before invoke' ? invoke : where === 'before event' ? event : event + 1;
      const truncated = { ...tx, logs: [...tx.logs.slice(0, end), 'Log truncated'] };
      expect(extractSwaps(pool, signature, truncated)).toEqual({
        swaps: [],
        refused: [{ signature, ordinal: 0, reason: 'transaction logs are truncated' }],
      });
      expect(extractSwaps(pool, signature, { ...truncated, failed: true })).toEqual({ swaps: [], refused: [] });
    });
  });

  it('gives the same rows however often and wherever a transaction is read', () => {
    const e = dlmmEvent(transactions[0]?.signature ?? '');
    const pool: SolanaPool = { key: e.pool, variant: 'dlmm', token0: SOL };
    expect(extractSwaps(pool, e.signature, of(e.signature))).toEqual(extractSwaps(pool, e.signature, of(e.signature)));
  });

  it('finds nothing for another pool, another program or a failed transaction', () => {
    const e = dlmmEvent(transactions[0]?.signature ?? '');
    const tx = of(e.signature);
    expect(extractSwaps({ key: SOL, variant: 'dlmm', token0: SOL }, e.signature, tx).swaps).toEqual([]);
    expect(extractSwaps({ key: e.pool, variant: 'clmm', token0: SOL }, e.signature, tx)).toEqual({
      swaps: [],
      refused: [],
    });
    expect(extractSwaps({ key: e.pool, variant: 'dlmm', token0: SOL }, e.signature, { ...tx, failed: true })).toEqual({
      swaps: [],
      refused: [],
    });
  });

  it('reports a swap it cannot store instead of dropping it: a transfer fee and a mint that is not the pool’s', () => {
    const signature = transactions[3]?.signature ?? '';
    const tx = of(signature);
    const at = tx.logs.findIndex((line) => line.startsWith('Program data: ') && line.length > 200);
    const bytes = Buffer.from((tx.logs[at] ?? '').slice('Program data: '.length), 'base64');
    expect(bytes.length).toBe(170);
    const withFee = Buffer.from(bytes);
    withFee.writeBigUInt64LE(5n, 72);
    const logs = tx.logs.map((line, i) => (i === at ? `Program data: ${withFee.toString('base64')}` : line));
    const pool: SolanaPool = {
      key: raydiumCpmm.key,
      variant: 'cpmm',
      token0: SOL,
      fees: { protocolFeeRate: 120_000n, fundFeeRate: 40_000n },
    };
    expect(extractSwaps(pool, signature, { ...tx, logs })).toMatchObject({
      swaps: [],
      refused: [{ signature, ordinal: 0, reason: 'a token transfer fee is not modelled' }],
    });
    expect(extractSwaps({ ...pool, token0: raydiumCpmm.expected.pool.token1Mint }, signature, tx)).toMatchObject({
      swaps: [expect.anything()],
    });
    expect(
      extractSwaps({ ...pool, token0: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, signature, tx).refused,
    ).toHaveLength(1);
  });
});
