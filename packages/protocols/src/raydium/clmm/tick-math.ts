// Ported from the program's `tick_math.rs`: the multipliers are `1 / sqrt(1.0001)^(2^i)` in Q64.64, copied from its
// source, never recomputed.
const MULTIPLIERS: readonly bigint[] = [
  0xfffcb933bd6fb800n,
  0xfff97272373d4000n,
  0xfff2e50f5f657000n,
  0xffe5caca7e10f000n,
  0xffcb9843d60f7000n,
  0xff973b41fa98e800n,
  0xff2ea16466c9b000n,
  0xfe5dee046a9a3800n,
  0xfcbe86c7900bb000n,
  0xf987a7253ac65800n,
  0xf3392b0822bb6000n,
  0xe7159475a2caf000n,
  0xd097f3bdfd2f2000n,
  0xa9f746462d9f8000n,
  0x70d869a156f31c00n,
  0x31be135f97ed3200n,
  0x9aa508b5b85a500n,
  0x5d6af8dedc582cn,
  0x2216e584f5fan,
];

const Q64 = 1n << 64n;
const U128_MAX = (1n << 128n) - 1n;
export const MIN_TICK = -443_636;
export const MAX_TICK = 443_636;
export const MIN_SQRT_PRICE_X64 = 4_295_048_016n;
export const MAX_SQRT_PRICE_X64 = 79_226_673_521_066_979_257_578_248_091n;

/** `get_sqrt_price_at_tick`: the sqrt price of `tick` in Q64.64, truncating as the program does. */
export function sqrtPriceAtTick(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) throw new RangeError('Tick out of range');
  const abs = Math.abs(tick);
  let ratio = (abs & 1) !== 0 ? (MULTIPLIERS[0] as bigint) : Q64;
  for (let i = 1; i < MULTIPLIERS.length; i++) if ((abs >> i) & 1) ratio = (ratio * (MULTIPLIERS[i] as bigint)) >> 64n;
  return tick > 0 ? U128_MAX / ratio : ratio;
}

const BIT_PRECISION = 16;

/** `get_tick_at_sqrt_price`: the greatest tick whose sqrt price is at most `sqrtPriceX64`. */
export function tickAtSqrtPrice(sqrtPriceX64: bigint): number {
  if (sqrtPriceX64 < MIN_SQRT_PRICE_X64 || sqrtPriceX64 >= MAX_SQRT_PRICE_X64)
    throw new RangeError('Sqrt price out of range');
  const msb = BigInt(sqrtPriceX64.toString(2).length - 1);
  const log2Integer = (msb - 64n) << 32n;
  let r = msb >= 64n ? sqrtPriceX64 >> (msb - 63n) : sqrtPriceX64 << (63n - msb);
  let bit = 0x8000_0000_0000_0000n;
  let fraction = 0n;
  for (let precision = 0; bit > 0n && precision < BIT_PRECISION; precision++) {
    r *= r;
    const moreThanTwo = r >> 127n;
    r >>= 63n + moreThanTwo;
    fraction += bit * moreThanTwo;
    bit >>= 1n;
  }
  const log2 = log2Integer + (fraction >> 32n);
  const logSqrt10001 = log2 * 59_543_866_431_248n;
  const low = Number((logSqrt10001 - 184_467_440_737_095_516n) >> 64n);
  const high = Number((logSqrt10001 + 15_793_534_762_490_258_745n) >> 64n);
  if (low === high) return low;
  return sqrtPriceAtTick(high) <= sqrtPriceX64 ? high : low;
}
