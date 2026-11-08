import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { raydiumCpmm, raydiumCpmmSwaps } from '../../../tests/index.ts';
import { raydiumPrograms } from '../deployments.ts';
import { decodeCpmmConfig, decodeCpmmPool, tokenAccountAmount } from './pool.ts';
import { quoteBaseInput } from './swap.ts';

const program = raydiumPrograms[0].address;
const decodedPool = decodeCpmmPool(raydiumCpmm.pool, program);
const decodedConfig = decodeCpmmConfig(raydiumCpmm.config, program);
if (!decodedPool.ok || !decodedConfig.ok) throw new Error('fixture does not decode');
const realPool = decodedPool.value;
const config = decodedConfig.value;
// A pool without held fees, so the vaults are the reserves and the property below is about the curve alone.
const cleanPool = {
  ...realPool,
  protocolFees0: 0n,
  protocolFees1: 0n,
  fundFees0: 0n,
  fundFees1: 0n,
  creatorFees0: 0n,
  creatorFees1: 0n,
};
const now = realPool.openTime + 1n;
const amount = fc.bigInt({ min: 1n, max: 10n ** 15n });

describe('quoteBaseInput', () => {
  it('pays less than the reserve and never less for a larger input (property)', () => {
    fc.assert(
      fc.property(
        amount,
        amount,
        amount,
        fc.boolean(),
        fc.constantFrom(0, 1, 2),
        (vault0, vault1, amountIn, zeroForOne, creatorFeeOn) => {
          const quote = (input: bigint) =>
            quoteBaseInput({
              pool: { ...cleanPool, creatorFeeOn },
              config,
              vault0,
              vault1,
              amountIn: input,
              zeroForOne,
              now,
            });
          const small = quote(amountIn);
          const large = quote(amountIn * 2n);
          const reserveOut = zeroForOne ? vault1 : vault0;
          if (small.ok && small.quote.amountOut >= reserveOut) return false;
          return !small.ok || !large.ok || large.quote.amountOut >= small.quote.amountOut;
        },
      ),
      { numRuns: 300 },
    );
  });

  it('equals the plain constant-product formula when every fee is zero', () => {
    const free = { ...config, tradeFeeRate: 0n, creatorFeeRate: 0n };
    fc.assert(
      fc.property(amount, amount, amount, (vault0, vault1, amountIn) => {
        const result = quoteBaseInput({
          pool: cleanPool,
          config: free,
          vault0,
          vault1,
          amountIn,
          zeroForOne: true,
          now,
        });
        const expected = (vault1 * amountIn) / (vault0 + amountIn);
        return expected === 0n ? !result.ok : result.ok && result.quote.amountOut === expected;
      }),
      { numRuns: 300 },
    );
  });

  it('refuses a pool whose swap is disabled or not yet open, a Token-2022 mint, and a bad amount', () => {
    const base = { config, vault0: 10n ** 12n, vault1: 10n ** 12n, amountIn: 1_000_000n, zeroForOne: true, now };
    expect(quoteBaseInput({ ...base, pool: { ...cleanPool, status: 4 } })).toEqual({ ok: false, reason: 'inactive' });
    expect(quoteBaseInput({ ...base, pool: cleanPool, now: realPool.openTime - 1n })).toEqual({
      ok: false,
      reason: 'inactive',
    });
    expect(
      quoteBaseInput({ ...base, pool: { ...cleanPool, token1Program: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' } }),
    ).toEqual({
      ok: false,
      reason: 'unsupported',
    });
    for (const amountIn of [0n, 1n << 64n])
      expect(quoteBaseInput({ ...base, pool: cleanPool, amountIn })).toEqual({ ok: false, reason: 'overflow' });
    expect(quoteBaseInput({ ...base, pool: { ...cleanPool, protocolFees0: 10n ** 13n } })).toEqual({
      ok: false,
      reason: 'insufficient-vault',
    });
  });

  it('refuses either vault when account validation fails', () => {
    const vault0 = tokenAccountAmount(raydiumCpmm.vault0, realPool.token0Program);
    const vault1 = tokenAccountAmount(raydiumCpmm.vault1, realPool.token1Program);
    const invalid = tokenAccountAmount({ ...raydiumCpmm.vault0, owner: 'x' }, realPool.token0Program);
    const base = { pool: realPool, config, amountIn: 1_000_000n, zeroForOne: true, now };
    expect(quoteBaseInput({ ...base, vault0: invalid, vault1 })).toEqual({
      ok: false,
      reason: 'insufficient-vault',
    });
    expect(quoteBaseInput({ ...base, vault0, vault1: invalid })).toEqual({
      ok: false,
      reason: 'insufficient-vault',
    });
  });

  it('takes the fees the pool holds out of the reserves', () => {
    const vault0 = tokenAccountAmount(raydiumCpmm.vault0, realPool.token0Program);
    const vault1 = tokenAccountAmount(raydiumCpmm.vault1, realPool.token1Program);
    const amountIn = 1_000_000_000n;
    const held = quoteBaseInput({ pool: realPool, config, vault0, vault1, amountIn, zeroForOne: true, now });
    const clean = quoteBaseInput({ pool: cleanPool, config, vault0, vault1, amountIn, zeroForOne: true, now });
    if (!held.ok || !clean.ok) throw new Error('quote failed');
    // Fees the pool holds are not reserves: with less token 0 in the curve, a token 0 input buys more of token 1.
    expect(held.quote.amountOut).toBeGreaterThan(clean.quote.amountOut);
  });
});

describe('quoteBaseInput against swaps the program executed', () => {
  // The event holds the reserves the program swapped against (the vaults without held fees), so held fees are zero.
  it.each(raydiumCpmmSwaps.filter((swap) => swap.baseInput))('reproduces the swap in $signature', (swap) => {
    expect(swap.inputTransferFee).toBe('0');
    expect(swap.outputTransferFee).toBe('0');
    const zeroForOne = swap.inputMint === realPool.token0Mint;
    expect(zeroForOne || swap.inputMint === realPool.token1Mint).toBe(true);
    const before = [BigInt(swap.inputVaultBefore), BigInt(swap.outputVaultBefore)] as const;
    const result = quoteBaseInput({
      pool: cleanPool,
      config,
      vault0: zeroForOne ? before[0] : before[1],
      vault1: zeroForOne ? before[1] : before[0],
      amountIn: BigInt(swap.inputAmount),
      zeroForOne,
      now,
    });
    if (!result.ok) throw new Error(result.reason);
    expect(result.quote).toMatchObject({
      amountIn: BigInt(swap.inputAmount),
      amountOut: BigInt(swap.outputAmount),
      tradeFee: BigInt(swap.tradeFee),
      creatorFee: BigInt(swap.creatorFee),
    });
  });
});
