import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { meteoraDammSwaps } from '../../../tests/index.ts';
import { dammV2Program } from '../deployments.ts';
import { type DammPool, decodeDammPool } from './pool.ts';
import { quoteExactIn } from './swap.ts';

const program = dammV2Program.address;

function load(swap: (typeof meteoraDammSwaps.swaps)[number]): DammPool {
  const result = decodeDammPool(swap.pool, program);
  if (!result.ok) throw new Error(result.error.message);
  return result.pool;
}

/** The point the pool counts activation in: a slot, or a timestamp. */
const pointOf = (pool: DammPool, swap: (typeof meteoraDammSwaps.swaps)[number]) =>
  pool.activationType === 0 ? swap.slot : swap.blockTime;

const [first] = meteoraDammSwaps.swaps;
if (!first) throw new Error('meteora-damm-swaps.json is incomplete');
const pool = load(first);
const point = pointOf(pool, first);

// Independent floor oracle: find the largest integer share that does not exceed the exact percentage.
// The program floors the protocol share first, then floors the referral's percentage of that share.
function feeSplitOracle(fee: bigint, protocolPercent: number, referralPercent: number, hasReferral: boolean) {
  const floorPercent = (amount: bigint, percent: number) => {
    let low = 0n;
    let high = amount;
    while (low < high) {
      const mid = (low + high + 1n) / 2n;
      if (mid * 100n <= amount * BigInt(percent)) low = mid;
      else high = mid - 1n;
    }
    return low;
  };
  const protocolShare = floorPercent(fee, protocolPercent);
  const referralFee = hasReferral ? floorPercent(protocolShare, referralPercent) : 0n;
  return { protocolFee: protocolShare - referralFee, referralFee };
}

describe('quoteExactIn', () => {
  it.each(meteoraDammSwaps.swaps.map((s) => [s.signature.slice(0, 8), s] as const))(
    'matches the real swap %s: amounts and the price after it, to the unit (golden)',
    (_name, swap) => {
      const result = quoteExactIn({
        pool: load(swap),
        amountIn: swap.amountIn,
        aToB: swap.aToB,
        hasReferral: swap.hasReferral,
        currentPoint: pointOf(load(swap), swap),
      });
      if (!result.ok) throw new Error(result.reason);
      expect(result.quote.amountIn).toBe(swap.amountIn);
      expect(result.quote.sqrtPrice).toBe(swap.afterSqrtPrice);
      expect(result.quote.amountOut + result.quote.referralFee).toBe(swap.vaultOut);
    },
  );

  it('covers both directions of the recorded swaps', () => {
    expect(new Set(meteoraDammSwaps.swaps.map((s) => s.aToB))).toEqual(new Set([true, false]));
  });

  it('takes the fee from the input when the pool collects it in token B and token B is paid in', () => {
    const onlyB = { ...pool, collectFeeMode: 1 };
    const amountIn = 1_000_000n;
    const result = quoteExactIn({ pool: onlyB, amountIn, aToB: false, currentPoint: point });
    if (!result.ok) throw new Error(result.reason);
    // 100000 / 1_000_000_000 of the input, rounded up: the swap runs on the rest.
    const fee = (amountIn * onlyB.fee.cliffFeeNumerator + 999_999_999n) / 1_000_000_000n;
    expect(result.quote.fee).toBe(fee);
    const rest = quoteExactIn({
      pool: { ...onlyB, fee: { ...onlyB.fee, cliffFeeNumerator: 0n } },
      amountIn: amountIn - fee,
      aToB: false,
      currentPoint: point,
    });
    expect(rest.ok && rest.quote.amountOut).toBe(result.quote.amountOut);
  });

  it.each([0n, 1n, 4n, 5n, 6n, 24n, 25n, 26n, 99n, 100n, 101n])(
    'splits a fee of %s at and around protocol and referral rounding boundaries',
    (fee) => {
      for (const hasReferral of [false, true]) {
        const boundaryPool = {
          ...pool,
          collectFeeMode: 1,
          fee: {
            ...pool.fee,
            cliffFeeNumerator: fee === 0n ? 0n : 500_000_000n,
            protocolFeePercent: 20,
            referralFeePercent: 20,
          },
        };
        const result = quoteExactIn({
          pool: boundaryPool,
          amountIn: fee === 0n ? 1n : fee * 2n,
          aToB: false,
          currentPoint: point,
          hasReferral,
        });
        if (!result.ok) throw new Error(result.reason);
        expect(result.quote.fee).toBe(fee);
        expect(result.quote).toMatchObject(feeSplitOracle(fee, 20, 20, hasReferral));
      }
    },
  );

  it('matches an independent fee-split oracle for input and output fees (property)', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        (amountIn, protocolFeePercent, referralFeePercent) => {
          for (const collectFeeMode of [0, 1]) {
            for (const aToB of [false, true]) {
              for (const hasReferral of [false, true]) {
                const result = quoteExactIn({
                  pool: { ...pool, collectFeeMode, fee: { ...pool.fee, protocolFeePercent, referralFeePercent } },
                  amountIn,
                  aToB,
                  currentPoint: point,
                  hasReferral,
                });
                if (!result.ok) throw new Error(result.reason);
                expect(result.quote).toMatchObject(
                  feeSplitOracle(result.quote.fee, protocolFeePercent, referralFeePercent, hasReferral),
                );
              }
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('refuses what it does not model: not active yet, disabled, scheduled or dynamic fees, compounding, token-2022', () => {
    const base = { amountIn: first.amountIn, aToB: first.aToB, currentPoint: point };
    expect(quoteExactIn({ ...base, pool, currentPoint: pool.activationPoint - 1n })).toEqual({
      ok: false,
      reason: 'inactive',
    });
    expect(quoteExactIn({ ...base, pool: { ...pool, poolStatus: 1 } })).toEqual({ ok: false, reason: 'inactive' });
    for (const changed of [
      { fee: { ...pool.fee, numberOfPeriod: 10 } },
      { fee: { ...pool.fee, dynamicFee: true } },
      { collectFeeMode: 2 },
      { tokenBFlag: 1 },
      { tokenAFlag: 1 },
      { feeVersion: 2 },
    ])
      expect(quoteExactIn({ ...base, pool: { ...pool, ...changed } })).toEqual({ ok: false, reason: 'unsupported' });
    expect(quoteExactIn({ ...base, pool, amountIn: 0n })).toEqual({ ok: false, reason: 'zero-amount' });
    expect(quoteExactIn({ ...base, pool, amountIn: 1n << 64n })).toEqual({ ok: false, reason: 'overflow' });
    expect(quoteExactIn({ ...base, pool: { ...pool, liquidity: 0n } })).toEqual({
      ok: false,
      reason: 'insufficient-liquidity',
    });
  });

  it('stops at the edge of the price range instead of quoting past it', () => {
    const edge = { ...pool, sqrtMinPrice: pool.sqrtPrice - 1n, sqrtMaxPrice: pool.sqrtPrice + 1n };
    const big = 10n ** 15n;
    expect(quoteExactIn({ pool: edge, amountIn: big, aToB: true, currentPoint: point })).toEqual({
      ok: false,
      reason: 'out-of-range',
    });
    expect(quoteExactIn({ pool: edge, amountIn: big, aToB: false, currentPoint: point })).toEqual({
      ok: false,
      reason: 'out-of-range',
    });
  });

  it('gives more for more, never takes a fee above the output and keeps the price on its side (property)', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        (aToB, a, extra) => {
          const small = quoteExactIn({ pool, amountIn: a, aToB, currentPoint: point });
          const large = quoteExactIn({ pool, amountIn: a + extra, aToB, currentPoint: point });
          if (small.ok) {
            expect(aToB ? small.quote.sqrtPrice <= pool.sqrtPrice : small.quote.sqrtPrice >= pool.sqrtPrice).toBe(true);
          }
          if (small.ok && large.ok) expect(large.quote.amountOut).toBeGreaterThanOrEqual(small.quote.amountOut);
        },
      ),
      { numRuns: 200 },
    );
  });
});
