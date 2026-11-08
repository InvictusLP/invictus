const E18 = 10n ** 18n;
/** The pair's fee denominator: its `fee()` is in parts per million of the input. */
const FEE_DENOMINATOR = 1_000_000n;
/** The pair's bound on the Newton iteration for the stable curve. */
const MAX_ITERATIONS = 255;

export type RamsesPair = Readonly<{
  /** `true` for the stable curve x³y + xy³ = k, `false` for constant product. */
  stable: boolean;
  reserveIn: bigint;
  reserveOut: bigint;
  /** The token's decimals count (`10 ** decimals` is the scale the pair keeps in `decimals0` and `decimals1`). */
  decimalsIn: number;
  decimalsOut: number;
  /** Whether the input is the pair's token0: its invariant `_k` scales the reserves in token order. */
  tokenInIsToken0: boolean;
  /** The pair's `fee()`, in parts per million of the input. */
  feePpm: bigint;
}>;

const positive = (value: bigint, what: string): void => {
  if (typeof value !== 'bigint' || value <= 0n) throw new RangeError(`${what} must be positive`);
};

const scale = (decimals: number): bigint => {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new RangeError('Invalid token decimals');
  return 10n ** BigInt(decimals);
};

/** The pair's `_f`: `x0·y³ + x0³·y` at 18 decimals, each product rounded down. */
const f = (x0: bigint, y: bigint): bigint =>
  (x0 * ((((y * y) / E18) * y) / E18)) / E18 + (((((x0 * x0) / E18) * x0) / E18) * y) / E18;

/** The pair's `_d`, the derivative of `f` in `y`. */
const d = (x0: bigint, y: bigint): bigint => (3n * x0 * ((y * y) / E18)) / E18 + (((x0 * x0) / E18) * x0) / E18;

/** The pair's `_get_y`: Newton's method, stopping once a step moves `y` by at most one. */
function getY(x0: bigint, xy: bigint, yStart: bigint): bigint {
  let y = yStart;
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const previous = y;
    const k = f(x0, y);
    y = k < xy ? y + ((xy - k) * E18) / d(x0, y) : y - ((k - xy) * E18) / d(x0, y);
    if ((y > previous ? y - previous : previous - y) <= 1n) return y;
  }
  return y;
}

/**
 * What a Ramses v2 pair pays out for `amountIn`, as its `getAmountOut` computes it: the fee comes off the input in
 * parts per million, rounded down; a volatile pair is constant product; a stable pair scales both reserves to 18
 * decimals and solves x³y + xy³ = k for the new output reserve; the result is one unit below the curve's. Exact
 * `bigint`, O(1) (at most 255 Newton steps).
 */
export function ramsesAmountOut(amountIn: bigint, pair: RamsesPair): bigint {
  const { stable, reserveIn, reserveOut, feePpm } = pair;
  positive(amountIn, 'The amount in');
  positive(reserveIn, 'The reserve in');
  positive(reserveOut, 'The reserve out');
  if (feePpm < 0n || feePpm >= FEE_DENOMINATOR) throw new RangeError('The fee must be at least 0 and below 1');
  const net = amountIn - (amountIn * feePpm) / FEE_DENOMINATOR;
  let out: bigint;
  if (stable) {
    const scaleIn = scale(pair.decimalsIn);
    const scaleOut = scale(pair.decimalsOut);
    const [scale0, scale1] = pair.tokenInIsToken0 ? [scaleIn, scaleOut] : [scaleOut, scaleIn];
    const [reserve0, reserve1] = pair.tokenInIsToken0 ? [reserveIn, reserveOut] : [reserveOut, reserveIn];
    const x = (reserve0 * E18) / scale0;
    const y = (reserve1 * E18) / scale1;
    const xy = (((x * y) / E18) * ((x * x) / E18 + (y * y) / E18)) / E18;
    const reserveA = pair.tokenInIsToken0 ? x : y;
    const reserveB = pair.tokenInIsToken0 ? y : x;
    const paid = reserveB - getY((net * E18) / scaleIn + reserveA, xy, reserveB);
    if (paid < 0n) throw new RangeError('The stable curve paid a negative amount');
    out = (paid * scaleOut) / E18;
  } else {
    out = (net * reserveOut) / (reserveIn + net);
  }
  if (out <= 0n) throw new RangeError('The pair would pay nothing');
  return out - 1n;
}
