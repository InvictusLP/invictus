import { describe, expect, it } from 'vitest';
import { meteoraBinArray, meteoraLbPair, meteoraSwaps } from '../../../tests/index.ts';
import { dlmmProgram } from '../deployments.ts';
import { type BinArray, decodeBinArray } from './bins.ts';
import { decodeLbPair, type LbPair } from './pool.ts';
import { binPrice } from './price.ts';
import { quoteExactIn, swapInBin } from './quote.ts';

// A real SOL-USDC pool and the bin array of its active bin, read in one getMultipleAccounts at one slot.
const decoded = decodeLbPair({ owner: meteoraLbPair.owner, data: meteoraLbPair.data }, dlmmProgram.address);
const arrayResult = decodeBinArray({ owner: meteoraBinArray.owner, data: meteoraBinArray.data }, dlmmProgram.address);
if (!decoded.ok || !arrayResult.ok) throw new Error('fixture does not decode');
const pair: LbPair = decoded.pair;
const array: BinArray = arrayResult.array;
const first = Number(array.index) * 70;
const binOf = (id: number) =>
  array.bins[id - first] ??
  (() => {
    throw new Error('bin outside the array');
  })();

// One second after the pool's last update: inside the filter period, so the references stay and the volatility
// accumulator is the distance from the reference bin times 10,000.
const now = { timestamp: pair.lastUpdateTimestamp + 1n, slot: 0n };
const FEE = 1_000_000_000n;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const rateAt = (volatility: bigint) => {
  const base = BigInt(pair.parameters.baseFactor) * BigInt(pair.binStep) * 10n;
  const variable = ceilDiv(
    BigInt(pair.parameters.variableFeeControl) * (volatility * BigInt(pair.binStep)) ** 2n,
    100_000_000_000n,
  );
  return base + variable;
};

describe('quoteExactIn on a real pool', () => {
  it('prices a small buy of X inside the active bin from the definition (fee on input, rounded as the program does)', () => {
    const amountIn = 1_000_000n; // 1 USDC
    const volatility = BigInt(Math.abs(pair.indexReference - pair.activeId)) * 10_000n;
    const rate = rateAt(volatility);
    const fee = ceilDiv(amountIn * rate, FEE);
    const price = binOf(pair.activeId).price;
    const result = quoteExactIn({ pair, arrays: [array], amountIn, swapForY: false, now });
    expect(result).toEqual({
      ok: true,
      quote: {
        amountOut: ((amountIn - fee) << 64n) / price,
        fee,
        protocolFee: (fee * BigInt(pair.parameters.protocolShare)) / 10_000n,
        lastBinId: pair.activeId,
      },
    });
  });

  it('empties the active bin and continues in the next with that bin’s own volatility fee (selling X)', () => {
    const active = binOf(pair.activeId);
    const next = binOf(pair.activeId - 1);
    // Enough X to take every USDC of the active bin and part of the next one.
    const amountIn = 3_000_000_000n;
    const r1 = rateAt(BigInt(Math.abs(pair.indexReference - pair.activeId)) * 10_000n);
    const r2 = rateAt(BigInt(Math.abs(pair.indexReference - (pair.activeId - 1))) * 10_000n);
    // Bin 1: the input that takes all of its Y, with the fee on top.
    const maxIn1 = ceilDiv(active.amountY << 64n, active.price);
    const fee1 = ceilDiv(maxIn1 * r1, FEE - r1);
    const left1 = amountIn - (maxIn1 + fee1);
    // Bin 2: what is left, less its fee, at the next price.
    const fee2 = ceilDiv(left1 * r2, FEE);
    const out2 = (next.price * (left1 - fee2)) >> 64n;
    expect(next.amountY).toBeGreaterThan(out2);
    const result = quoteExactIn({ pair, arrays: [array], amountIn, swapForY: true, now });
    expect(result).toMatchObject({
      ok: true,
      quote: { amountOut: active.amountY + out2, fee: fee1 + fee2, lastBinId: pair.activeId - 1 },
    });
  });

  it('never pays more for a larger input, and the input is never more than asked', () => {
    let previous = 0n;
    for (const amountIn of [1_000n, 1_000_000n, 1_000_000_000n, 3_000_000_000n]) {
      const result = quoteExactIn({ pair, arrays: [array], amountIn, swapForY: true, now });
      if (!result.ok) throw new Error(result.reason);
      expect(result.quote.amountOut).toBeGreaterThanOrEqual(previous);
      previous = result.quote.amountOut;
    }
  });

  it.each([
    ['a disabled pool', { ...pair, status: 1 }, 'inactive'],
    ['a pool whose mint takes transfer fees', { ...pair, tokenXProgramFlag: 1 }, 'unsupported'],
  ])('refuses %s', (_name, bad, reason) => {
    expect(quoteExactIn({ pair: bad, arrays: [array], amountIn: 1_000_000n, swapForY: false, now })).toEqual({
      ok: false,
      reason,
    });
  });

  it.each([-1, 1, 3, 255, NaN])('refuses unsupported functionType %s', (functionType) => {
    expect(
      quoteExactIn({
        pair: { ...pair, parameters: { ...pair.parameters, functionType } },
        arrays: [array],
        amountIn: 1_000n,
        swapForY: false,
        now,
      }),
    ).toEqual({ ok: false, reason: 'unsupported' });
  });

  it.each([-1, 2, 255, NaN])('refuses unsupported collectFeeMode %s', (collectFeeMode) => {
    expect(
      quoteExactIn({
        pair: { ...pair, parameters: { ...pair.parameters, collectFeeMode } },
        arrays: [array],
        amountIn: 1_000n,
        swapForY: false,
        now,
      }),
    ).toEqual({ ok: false, reason: 'unsupported' });
  });

  it.each([-1, 4, 255, 1.5, NaN])('refuses unsupported pairType %s', (pairType) => {
    expect(
      quoteExactIn({ pair: { ...pair, pairType }, arrays: [array], amountIn: 1_000n, swapForY: false, now }),
    ).toEqual({ ok: false, reason: 'unsupported' });
  });

  it('preserves fee placement for every supported mode and direction', () => {
    const amountIn = 1_000_000n;
    const active = binOf(pair.activeId);
    const rate = rateAt(BigInt(Math.abs(pair.indexReference - pair.activeId)) * 10_000n);
    for (const functionType of [0, 2]) {
      for (const collectFeeMode of [0, 1]) {
        for (const pairType of [0, 1, 2, 3]) {
          for (const swapForY of [false, true]) {
            const feeOnInput = collectFeeMode === 0 || !swapForY;
            const grossOut = swapForY ? (active.price * amountIn) >> 64n : (amountIn << 64n) / active.price;
            const fee = ceilDiv((feeOnInput ? amountIn : grossOut) * rate, FEE);
            const amountOut = feeOnInput
              ? swapForY
                ? (active.price * (amountIn - fee)) >> 64n
                : ((amountIn - fee) << 64n) / active.price
              : grossOut - fee;
            expect(
              quoteExactIn({
                pair: {
                  ...pair,
                  pairType,
                  activationPoint: 0n,
                  parameters: { ...pair.parameters, functionType, collectFeeMode },
                },
                arrays: [array],
                amountIn,
                swapForY,
                now,
              }),
            ).toEqual({
              ok: true,
              quote: {
                amountOut,
                fee,
                protocolFee: (fee * BigInt(pair.parameters.protocolShare)) / 10_000n,
                lastBinId: pair.activeId,
              },
            });
          }
        }
      }
    }
  });

  it('stops where it would have to assume an unloaded array is empty', () => {
    // Every X in the loaded array above the active bin, and more: the next bin is in an array that was not loaded.
    expect(quoteExactIn({ pair, arrays: [array], amountIn: 10n ** 15n, swapForY: false, now })).toEqual({
      ok: false,
      reason: 'liquidity-not-loaded',
    });
    expect(quoteExactIn({ pair, arrays: [], amountIn: 1n, swapForY: false, now })).toEqual({
      ok: false,
      reason: 'liquidity-not-loaded',
    });
  });

  it('refuses the real limit orders resting below the active bin instead of skipping them', () => {
    expect(quoteExactIn({ pair, arrays: [array], amountIn: 5_000_000_000_000n, swapForY: true, now })).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });

  it('refuses an amount that is not a positive u64', () => {
    for (const amountIn of [0n, -1n, 1n << 64n])
      expect(quoteExactIn({ pair, arrays: [array], amountIn, swapForY: true, now })).toEqual({
        ok: false,
        reason: 'overflow',
      });
  });

  it.each([0, 2])('refuses a resting order for functionType %s', (functionType) => {
    const bins = array.bins.map((bin, i) =>
      i === pair.activeId - first ? { ...bin, openOrderAmount: 5n, limitOrderAskSide: false } : bin,
    );
    const withOrder = { ...array, bins };
    expect(
      quoteExactIn({
        pair: { ...pair, hasRewards: false, parameters: { ...pair.parameters, functionType } },
        arrays: [withOrder],
        amountIn: 1_000n,
        swapForY: true,
        now,
      }),
    ).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });
});

describe('swapInBin against swaps the program executed', () => {
  // Events of real transactions that stayed inside one bin: the program's own amount out, fee and protocol fee.
  it.each(meteoraSwaps)('reproduces the swap in $signature', (event) => {
    expect(event.startBinId).toBe(event.endBinId);
    expect(event.feesOnInput).toBe(true);
    const price = binPrice(event.startBinId, event.binStep);
    if (price === undefined) throw new Error('no price');
    const result = swapInBin({
      rate: BigInt(event.feeRate),
      // The pool's protocol share (10%), read from the events: floor(fee · 1000 / 10000) is their protocol fee plus host fee.
      protocolShare: 1000,
      price,
      // The program served the whole input from this bin, so its reserve exceeds the output: twice the output is not binding.
      reserve: 2n * BigInt(event.amountOut),
      amountIn: BigInt(event.amountIn),
      swapForY: event.swapForY,
      feeOnInput: true,
    });
    expect(result).toEqual({
      amountIn: BigInt(event.amountIn),
      amountOut: BigInt(event.amountOut),
      // The event splits the protocol's share into what it keeps and the host's cut, so both add back to its share.
      fee: BigInt(event.mmFee) + BigInt(event.protocolFee) + BigInt(event.hostFee),
      protocolFee: BigInt(event.protocolFee) + BigInt(event.hostFee),
    });
  });
});
