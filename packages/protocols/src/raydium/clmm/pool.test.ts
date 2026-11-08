import { describe, expect, it } from 'vitest';
import { raydiumClmmPool } from '../../../tests/index.ts';
import { raydiumPrograms } from '../deployments.ts';
import { decodeClmmPool } from './pool.ts';
import { MAX_SQRT_PRICE_X64, MIN_SQRT_PRICE_X64, sqrtPriceAtTick, tickAtSqrtPrice } from './tick-math.ts';

const program = raydiumPrograms.find((p) => p.variant === 'clmm')?.address ?? '';
const e = raydiumClmmPool.expected;

describe('decodeClmmPool', () => {
  it('reads a real pool to the values read by hand', () => {
    const result = decodeClmmPool(raydiumClmmPool, program);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.pool).toEqual({
      ammConfig: e.ammConfig,
      tokenMint0: e.tokenMint0,
      tokenMint1: e.tokenMint1,
      tokenVault0: e.tokenVault0,
      tokenVault1: e.tokenVault1,
      mintDecimals0: e.mintDecimals0,
      mintDecimals1: e.mintDecimals1,
      tickSpacing: e.tickSpacing,
      liquidity: BigInt(e.liquidity),
      sqrtPriceX64: BigInt(e.sqrtPriceX64),
      tickCurrent: e.tickCurrent,
      protocolFeesToken0: BigInt(e.protocolFeesToken0),
      protocolFeesToken1: BigInt(e.protocolFeesToken1),
      fundFeesToken0: BigInt(e.fundFeesToken0),
      fundFeesToken1: BigInt(e.fundFeesToken1),
      status: e.status,
      feeOn: e.feeOn,
      openTime: BigInt(e.openTime),
      tickArrayBitmap: e.tickArrayBitmap.map(BigInt),
      hasRewards: e.rewardMints.some((mint) => mint !== '11111111111111111111111111111111'),
      hasDynamicFee: false,
    });
  });

  it('refuses zero tick spacing in an otherwise valid pool account', () => {
    const data = new Uint8Array(raydiumClmmPool.data);
    new DataView(data.buffer).setUint16(235, 0, true);
    expect(decodeClmmPool({ owner: program, data }, program)).toMatchObject({
      ok: false,
      error: { reason: 'malformed-data' },
    });
  });

  it('stores a sqrt price the tick math agrees with: it lies inside its own tick (golden)', () => {
    const result = decodeClmmPool(raydiumClmmPool, program);
    if (!result.ok) throw new Error(result.error.message);
    const { sqrtPriceX64, tickCurrent } = result.pool;
    expect(sqrtPriceAtTick(tickCurrent)).toBeLessThanOrEqual(sqrtPriceX64);
    expect(sqrtPriceAtTick(tickCurrent + 1)).toBeGreaterThan(sqrtPriceX64);
    expect(tickAtSqrtPrice(sqrtPriceX64)).toBe(tickCurrent);
  });

  it('refuses another owner, another account type and any other length', () => {
    expect(decodeClmmPool({ ...raydiumClmmPool, owner: 'x' }, program)).toMatchObject({
      error: { reason: 'wrong-owner' },
    });
    const other = new Uint8Array(raydiumClmmPool.data);
    other[0] = 0;
    expect(decodeClmmPool({ owner: program, data: other }, program)).toMatchObject({
      error: { reason: 'unknown-account' },
    });
    expect(decodeClmmPool({ owner: program, data: raydiumClmmPool.data.subarray(0, 1500) }, program)).toMatchObject({
      error: { reason: 'malformed-data' },
    });
    const badFee = new Uint8Array(raydiumClmmPool.data);
    badFee[390] = 3;
    expect(decodeClmmPool({ owner: program, data: badFee }, program)).toMatchObject({
      error: { reason: 'malformed-data' },
    });
  });
});

describe('tick math', () => {
  it('has the program’s bounds', () => {
    expect(sqrtPriceAtTick(-443_636)).toBe(MIN_SQRT_PRICE_X64);
    expect(sqrtPriceAtTick(443_636)).toBe(MAX_SQRT_PRICE_X64);
    expect(tickAtSqrtPrice(MIN_SQRT_PRICE_X64)).toBe(-443_636);
    expect(tickAtSqrtPrice(MAX_SQRT_PRICE_X64 - 1n)).toBe(443_635);
    expect(() => sqrtPriceAtTick(443_637)).toThrow(RangeError);
    expect(() => tickAtSqrtPrice(MAX_SQRT_PRICE_X64)).toThrow(RangeError);
  });
});
