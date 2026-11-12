import { describe, expect, it } from 'vitest';
import type { SolanaLeaf } from './decode.ts';
import { swapIntent } from './intent.ts';
import {
  computeBudgetProgram,
  meteoraDlmmProgram,
  raydiumClmmProgram,
  raydiumCpmmProgram,
  systemProgram,
} from './programs.ts';

const W = 'wallet';
const leaf = (program: string, name: string, args: object, index = 0): SolanaLeaf => ({ program, name, args, index });
const cpmm = (payer = W, index = 0) =>
  leaf(
    raydiumCpmmProgram.address,
    'swapBaseInput',
    { payer, pool: 'pool', inputAccount: 'in', outputAccount: 'out', amountIn: 10n, minimumAmountOut: 9n },
    index,
  );
const price = leaf(computeBudgetProgram.address, 'setComputeUnitPrice', { microLamports: 1n }, 1);

describe('swapIntent', () => {
  it('reads one swap beside a compute budget instruction', () => {
    expect(swapIntent([cpmm(), price], W)).toEqual({
      ok: true,
      swap: {
        program: raydiumCpmmProgram.address,
        pool: 'pool',
        wallet: W,
        inputAccount: 'in',
        outputAccount: 'out',
        amountIn: 10n,
        minimumAmountOut: 9n,
      },
    });
  });

  it('names the DLMM user and the CLMM amount and threshold the same way', () => {
    const dlmm = leaf(meteoraDlmmProgram.address, 'swap2', {
      pool: 'p',
      user: W,
      userInAccount: 'a',
      userOutAccount: 'b',
      amountIn: 5n,
      minimumAmountOut: 4n,
    });
    expect(swapIntent([dlmm], W)).toMatchObject({
      ok: true,
      swap: { inputAccount: 'a', amountIn: 5n, minimumAmountOut: 4n },
    });
    const clmm = (isBaseInput: boolean) =>
      leaf(raydiumClmmProgram.address, 'swapV2', {
        payer: W,
        pool: 'p',
        inputAccount: 'a',
        outputAccount: 'b',
        amount: 7n,
        otherAmountThreshold: 6n,
        isBaseInput,
      });
    expect(swapIntent([clmm(true)], W)).toMatchObject({ ok: true, swap: { amountIn: 7n, minimumAmountOut: 6n } });
    expect(swapIntent([clmm(false)], W)).toEqual({ ok: false, reason: 'exact-out-swap', index: 0 });
  });

  it('refuses no swap, two swaps, another signer and any other instruction', () => {
    expect(swapIntent([price], W)).toEqual({ ok: false, reason: 'no-swap', index: null });
    expect(swapIntent([cpmm(), cpmm(W, 1)], W)).toEqual({ ok: false, reason: 'several-swaps', index: 1 });
    expect(swapIntent([cpmm('someone')], W)).toEqual({ ok: false, reason: 'other-signer', index: 0 });
    const transfer = leaf(systemProgram.address, 'transfer', { lamports: 1n }, 1);
    expect(swapIntent([cpmm(), transfer], W)).toEqual({ ok: false, reason: 'other-instruction', index: 1 });
    const remove = leaf(meteoraDlmmProgram.address, 'removeLiquidityByRange2', { sender: W }, 1);
    expect(swapIntent([cpmm(), remove], W)).toEqual({ ok: false, reason: 'other-instruction', index: 1 });
  });
});
