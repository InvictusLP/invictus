import { MAX_TICK, MIN_TICK } from '@invictus/protocols';
import { z } from 'zod';

/**
 * The most JSON text a stored distribution may take. The column allows 256 KiB of binary JSON; text of this size stays
 * well inside it, whatever the numbers are.
 */
export const MAX_DEPTH_BYTES = 196_608;

const MAX_NET = (1n << 127n) - 1n;

const point = z.strictObject({
  tick: z.int().min(MIN_TICK).max(MAX_TICK),
  /** Net liquidity added when the price crosses the tick upward, in base units; never zero. */
  net: z
    .string()
    .regex(/^-?[1-9][0-9]{0,38}$/)
    .refine((text) => {
      const value = BigInt(text);
      return value >= -MAX_NET && value <= MAX_NET;
    }),
});

/** The initialised ticks of a Uniswap tick-spacing pool, ascending and unique, within the stored size. */
export const tickPointsSchema = z
  .array(point)
  .refine((points) => points.every((p, i) => i === 0 || (points[i - 1] as { tick: number }).tick < p.tick), {
    message: 'ticks must ascend and be unique',
  })
  .refine((points) => JSON.stringify(points).length <= MAX_DEPTH_BYTES, { message: 'distribution too large' });

export type TickPoint = z.infer<typeof point>;

/** A pool's distribution: the points, or why there are none. Never a cut-off list. */
export type TickDepth =
  | Readonly<{ state: 'exact'; points: readonly TickPoint[] }>
  | Readonly<{ state: 'unavailable'; reason: 'too-many-points' }>;

/** Liquidity added (positive) or removed (negative) on the ticks `[tickLower, tickUpper)`. */
export type DepthChange = Readonly<{ tickLower: number; tickUpper: number; liquidityDelta: bigint }>;

export const EMPTY_TICK_DEPTH: TickDepth = { state: 'exact', points: [] };

/**
 * Applies liquidity changes to a distribution: a change adds its delta at the lower tick and subtracts it at the upper
 * one, and a tick left at zero is no longer initialised. The result depends only on the multiset of changes, so
 * folding in any batches, live or replayed, gives the same points. An unavailable distribution stays so: what was not
 * kept cannot be rebuilt. Costs O((n + k) log (n + k)) for n points and k changes.
 */
export function foldTickDepth(depth: TickDepth, changes: readonly DepthChange[]): TickDepth {
  if (depth.state === 'unavailable' || changes.length === 0) return depth;
  const nets = new Map(depth.points.map((p) => [p.tick, BigInt(p.net)]));
  const add = (tick: number, delta: bigint): void => {
    nets.set(tick, (nets.get(tick) ?? 0n) + delta);
  };
  for (const { tickLower, tickUpper, liquidityDelta } of changes) {
    if (!Number.isInteger(tickLower) || !Number.isInteger(tickUpper) || tickLower < MIN_TICK || tickUpper > MAX_TICK)
      throw new RangeError('Tick out of range');
    if (tickLower >= tickUpper) throw new RangeError('Tick range must be ascending');
    add(tickLower, liquidityDelta);
    add(tickUpper, -liquidityDelta);
  }
  const points: TickPoint[] = [...nets]
    .filter(([, net]) => net !== 0n)
    .sort(([a], [b]) => a - b)
    .map(([tick, net]) => ({ tick, net: net.toString() }));
  return JSON.stringify(points).length > MAX_DEPTH_BYTES
    ? { state: 'unavailable', reason: 'too-many-points' }
    : { state: 'exact', points };
}

/** Takes changes back out: the distribution before them, when they were the latest. */
export const undoTickDepth = (depth: TickDepth, changes: readonly DepthChange[]): TickDepth =>
  foldTickDepth(
    depth,
    changes.map((change) => ({ ...change, liquidityDelta: -change.liquidityDelta })),
  );
