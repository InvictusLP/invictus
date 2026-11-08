import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { raydiumClmmSwaps } from '../../../tests/index.ts';
import { decodeClmmConfig } from './config.ts';
import { decodeClmmPool } from './pool.ts';
import { quoteExactInput } from './swap.ts';
import { decodeTickArray, type TickArray } from './tick-array.ts';

const { program } = raydiumClmmSwaps;
const configResult = decodeClmmConfig(raydiumClmmSwaps.config, program);
if (!configResult.ok) throw new Error(configResult.error.message);
const { config } = configResult;

function load(swap: (typeof raydiumClmmSwaps.swaps)[number]) {
  const poolResult = decodeClmmPool(swap.pool, program);
  if (!poolResult.ok) throw new Error(poolResult.error.message);
  const { pool } = poolResult;
  const tickArrays = new Map<number, TickArray>();
  for (const account of swap.tickArrays) {
    const result = decodeTickArray(account, program, pool.tickSpacing);
    if (!result.ok) throw new Error(result.error.message);
    tickArrays.set(result.tickArray.startTickIndex, result.tickArray);
  }
  return { pool, tickArrays };
}

const [first, second] = raydiumClmmSwaps.swaps;
if (!first || !second) throw new Error('raydium-clmm-swaps.json is incomplete');

describe('quoteExactInput', () => {
  it.each(raydiumClmmSwaps.swaps.map((s) => [s.signature.slice(0, 8), s] as const))(
    'matches the real swap %s: amounts and the pool after it, to the unit (golden)',
    (_name, swap) => {
      const { pool, tickArrays } = load(swap);
      const result = quoteExactInput({
        pool,
        now: pool.openTime + 1n,
        config,
        tickArrays,
        amountIn: swap.amountIn,
        zeroForOne: swap.zeroForOne,
      });
      if (!result.ok) throw new Error(result.reason);
      expect(result.quote).toMatchObject({
        amountIn: swap.amountIn,
        amountOut: swap.amountOut,
        sqrtPriceX64: swap.after.sqrtPriceX64,
        tickCurrent: swap.after.tickCurrent,
        liquidity: swap.after.liquidity,
      });
    },
  );

  it.each([-1n, 0n, 1n])('allows swaps only after openTime (offset %s seconds)', (offset) => {
    const { pool, tickArrays } = load(first);
    const result = quoteExactInput({
      pool,
      config,
      tickArrays,
      now: pool.openTime + offset,
      amountIn: first.amountIn,
      zeroForOne: first.zeroForOne,
    });
    if (offset <= 0n) expect(result).toEqual({ ok: false, reason: 'inactive' });
    else {
      expect(result).toMatchObject({
        ok: true,
        quote: { amountIn: first.amountIn, amountOut: first.amountOut },
      });
    }
  });

  it.each([0, -1, 0.5, NaN, Infinity, -Infinity, Number.MAX_VALUE])(
    'refuses invalid tick spacing %s before traversing an empty bitmap',
    (tickSpacing) => {
      const { pool } = load(first);
      for (const zeroForOne of [true, false]) {
        expect(
          quoteExactInput({
            pool: { ...pool, tickSpacing, tickArrayBitmap: [0n] },
            config,
            tickArrays: new Map(),
            amountIn: 1n,
            zeroForOne,
            now: pool.openTime + 1n,
          }),
        ).toEqual({ ok: false, reason: 'unsupported' });
      }
    },
  );

  it.each([NaN, Infinity, -Infinity])('refuses a non-finite bitmap position from tick %s', (tickCurrent) => {
    const { pool } = load(first);
    expect(
      quoteExactInput({
        pool: { ...pool, tickCurrent, tickArrayBitmap: [0n] },
        config,
        tickArrays: new Map(),
        amountIn: 1n,
        zeroForOne: true,
        now: pool.openTime + 1n,
      }),
    ).toEqual({ ok: false, reason: 'unsupported' });
  });

  it('crosses an initialized tick and takes the pool’s liquidity change from it', () => {
    const crossing = raydiumClmmSwaps.swaps.filter((swap) => {
      const { pool, tickArrays } = load(swap);
      const r = quoteExactInput({
        pool,
        now: pool.openTime + 1n,
        config,
        tickArrays,
        amountIn: swap.amountIn,
        zeroForOne: swap.zeroForOne,
      });
      return r.ok && r.quote.ticksCrossed > 0 && r.quote.liquidity !== pool.liquidity;
    });
    expect(crossing.length).toBeGreaterThan(0);
  });

  it('names the tick array it needs instead of guessing when it is not supplied', () => {
    const { pool } = load(first);
    const result = quoteExactInput({
      pool,
      now: pool.openTime + 1n,
      config,
      tickArrays: new Map(),
      amountIn: first.amountIn,
      zeroForOne: first.zeroForOne,
    });
    expect(result).toMatchObject({ ok: false, reason: 'missing-tick-array' });
    expect(result.ok ? undefined : result.tickArrayStart).toBeTypeOf('number');
  });

  it('refuses what it does not model: a disabled swap, a dynamic fee, a fee on one token, no amount', () => {
    const { pool, tickArrays } = load(first);
    const base = {
      now: pool.openTime + 1n,
      config,
      tickArrays,
      amountIn: first.amountIn,
      zeroForOne: first.zeroForOne,
    };
    expect(quoteExactInput({ ...base, pool: { ...pool, status: 0x10 } })).toEqual({ ok: false, reason: 'inactive' });
    expect(quoteExactInput({ ...base, pool: { ...pool, hasDynamicFee: true } })).toEqual({
      ok: false,
      reason: 'unsupported',
    });
    expect(quoteExactInput({ ...base, pool: { ...pool, feeOn: 1 } })).toEqual({ ok: false, reason: 'unsupported' });
    expect(quoteExactInput({ ...base, pool, amountIn: 0n })).toEqual({ ok: false, reason: 'zero-amount' });
    expect(quoteExactInput({ ...base, pool, amountIn: 1n << 64n })).toEqual({ ok: false, reason: 'overflow' });
  });

  it('stops at the edge of the default bitmap instead of quoting past it', () => {
    const { pool, tickArrays } = load(second);
    const result = quoteExactInput({
      now: pool.openTime + 1n,
      pool: { ...pool, tickArrayBitmap: pool.tickArrayBitmap.map(() => 0n) },
      config,
      tickArrays,
      amountIn: second.amountIn,
      zeroForOne: second.zeroForOne,
    });
    expect(result).toEqual({ ok: false, reason: 'unsupported' });
  });

  it('never takes more than the input, gives more for more, and takes it all or says why not (property)', () => {
    const { pool, tickArrays } = load(first);
    const run = (amountIn: bigint) =>
      quoteExactInput({ pool, now: pool.openTime + 1n, config, tickArrays, amountIn, zeroForOne: first.zeroForOne });
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10n ** 12n }), fc.bigInt({ min: 1n, max: 10n ** 12n }), (a, extra) => {
        const small = run(a);
        const large = run(a + extra);
        if (small.ok) {
          expect(small.quote.amountIn).toBe(a);
          expect(small.quote.fee).toBeLessThanOrEqual(a);
        }
        if (small.ok && large.ok) expect(large.quote.amountOut).toBeGreaterThanOrEqual(small.quote.amountOut);
      }),
      { numRuns: 200 },
    );
  });
});

describe('decodeTickArray', () => {
  const account = first.tickArrays[0];
  if (!account) throw new Error('raydium-clmm-swaps.json is incomplete');

  it('lists the initialized ticks of a real array in ascending order', () => {
    const result = decodeTickArray(account, program, 1);
    if (!result.ok) throw new Error(result.error.message);
    const { ticks, startTickIndex } = result.tickArray;
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.map((t) => t.tick)).toEqual([...ticks.map((t) => t.tick)].sort((a, b) => a - b));
    expect(ticks.every((t) => t.tick >= startTickIndex && t.tick < startTickIndex + 60)).toBe(true);
    expect(ticks.every((t) => t.liquidityGross > 0n)).toBe(true);
  });

  it('refuses another owner, another account type, any other length and a start off the spacing', () => {
    expect(decodeTickArray({ ...account, owner: 'x' }, program, 1)).toMatchObject({ error: { reason: 'wrong-owner' } });
    const other = new Uint8Array(account.data);
    other[0] = 0;
    expect(decodeTickArray({ owner: program, data: other }, program, 1)).toMatchObject({
      error: { reason: 'unknown-account' },
    });
    expect(decodeTickArray({ owner: program, data: account.data.subarray(0, 10_000) }, program, 1)).toMatchObject({
      error: { reason: 'malformed-data' },
    });
    expect(decodeTickArray(account, program, 7)).toMatchObject({ error: { reason: 'malformed-data' } });
  });
});

describe('decodeClmmConfig', () => {
  it('reads a real config', () => {
    expect(config).toEqual({ protocolFeeRate: 120000, tradeFeeRate: 400, tickSpacing: 1, fundFeeRate: 40000 });
  });

  it('refuses another owner, another account type and any other length', () => {
    expect(decodeClmmConfig({ ...raydiumClmmSwaps.config, owner: 'x' }, program)).toMatchObject({
      error: { reason: 'wrong-owner' },
    });
    const other = new Uint8Array(raydiumClmmSwaps.config.data);
    other[0] = 0;
    expect(decodeClmmConfig({ owner: program, data: other }, program)).toMatchObject({
      error: { reason: 'unknown-account' },
    });
    expect(
      decodeClmmConfig({ owner: program, data: raydiumClmmSwaps.config.data.subarray(0, 100) }, program),
    ).toMatchObject({ error: { reason: 'malformed-data' } });
  });
});
