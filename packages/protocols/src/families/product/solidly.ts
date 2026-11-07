const E18 = 10n ** 18n;
const BPS = 10_000n;
/** The pool's own bound on the Newton iteration for the stable curve. */
const MAX_ITERATIONS = 255;

export type SolidlyPool = Readonly<{
  /** `true` for the stable curve x³y + xy³ = k, `false` for constant product. */
  stable: boolean;
  reserveIn: bigint;
  reserveOut: bigint;
  /** The token's decimals count, as the pool reads them (`10 ** decimals` is its scale). */
  decimalsIn: number;
  decimalsOut: number;
  /** Whether the input is the pool's token0; `_get_y` uses token0/token1 scales in its adjacent check. */
  tokenInIsToken0: boolean;
  /** The fee the factory reports for the pool, in basis points of the input. */
  feeBps: bigint;
}>;

const positive = (value: bigint, what: string): void => {
  if (typeof value !== 'bigint' || value <= 0n) throw new RangeError(`${what} must be positive`);
};

const scale = (decimals: number): bigint => {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new RangeError('Invalid token decimals');
  return 10n ** BigInt(decimals);
};

/** `xy(x² + y²)` at 18 decimals, each product rounded down as the pool's `_f` does. */
const f = (x0: bigint, y: bigint): bigint => (((x0 * y) / E18) * ((x0 * x0) / E18 + (y * y) / E18)) / E18;

/** The derivative of `f` in `y`, as `_d` rounds it. */
const d = (x0: bigint, y: bigint): bigint => (3n * x0 * ((y * y) / E18)) / E18 + (((x0 * x0) / E18) * x0) / E18;

/** The new reserve of the output token that keeps the stable invariant `xy` after the input reaches `x0`. */
function getY(x0: bigint, xy: bigint, yStart: bigint, scale0: bigint, scale1: bigint): bigint {
  let y = yStart;
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const k = f(x0, y);
    if (k < xy) {
      let dy = ((xy - k) * E18) / d(x0, y);
      if (dy === 0n) {
        // The pool calls `_k` here, scaling these already-normalized values again in token order.
        if (f((x0 * E18) / scale0, ((y + 1n) * E18) / scale1) > xy) return y + 1n;
        dy = 1n;
      }
      y += dy;
    } else {
      let dy = ((k - xy) * E18) / d(x0, y);
      if (dy === 0n) {
        if (k === xy || f(x0, y - 1n) < xy) return y;
        dy = 1n;
      }
      y -= dy;
    }
  }
  throw new RangeError('Stable curve did not converge');
}

/**
 * What a Solidly-style pool (Aerodrome v2) pays out for `amountIn`, as its `getAmountOut` computes it: the fee comes
 * off the input in whole basis points, rounded down; a volatile pool is constant product; a stable pool scales both
 * reserves to 18 decimals and solves the curve x³y + xy³ = k for the new output reserve by Newton's method (at most
 * 255 steps). Exact `bigint`, O(1).
 */
export function solidlyAmountOut(amountIn: bigint, pool: SolidlyPool): bigint {
  const { stable, reserveIn, reserveOut, feeBps } = pool;
  positive(amountIn, 'The amount in');
  positive(reserveIn, 'The reserve in');
  positive(reserveOut, 'The reserve out');
  if (feeBps < 0n || feeBps >= BPS) throw new RangeError('The fee must be at least 0 and below 1');
  const net = amountIn - (amountIn * feeBps) / BPS;
  if (!stable) return (net * reserveOut) / (reserveIn + net);
  const scaleIn = scale(pool.decimalsIn);
  const scaleOut = scale(pool.decimalsOut);
  const x = (reserveIn * E18) / scaleIn;
  const y = (reserveOut * E18) / scaleOut;
  const xy = (((x * y) / E18) * ((x * x) / E18 + (y * y) / E18)) / E18;
  const [scale0, scale1] = pool.tokenInIsToken0 ? [scaleIn, scaleOut] : [scaleOut, scaleIn];
  const paid = y - getY(x + (net * E18) / scaleIn, xy, y, scale0, scale1);
  return (paid * scaleOut) / E18;
}
