import type { Hex } from '../decode/call.ts';

/** A token, by its address in lower case, or the chain's native coin. */
export type Asset = Hex | 'native';

/** What a simulation says one asset did to the signing wallet: positive in, negative out, in base units. */
export type BalanceChange = Readonly<{ asset: Asset; delta: bigint }>;

/** What the user confirmed for one asset: the most that may leave and the least that must arrive. */
export type AssetBound = Readonly<{ asset: Asset; maxOut: bigint; minIn: bigint }>;
export type Bounds = readonly AssetBound[];

export type BoundsRefusal =
  | Readonly<{ reason: 'outflow-over-bound'; asset: Asset; out: bigint; maxOut: bigint }>
  | Readonly<{ reason: 'inflow-under-bound'; asset: Asset; in: bigint; minIn: bigint }>
  | Readonly<{ reason: 'unexpected-outflow'; asset: Asset; out: bigint }>;

const PPB = 1_000_000_000n;

/** Several changes of one asset are one change: the sum, since only the net matters to a wallet. */
function netOf(changes: readonly BalanceChange[]): Map<Asset, bigint> {
  const net = new Map<Asset, bigint>();
  for (const { asset, delta } of changes) net.set(asset, (net.get(asset) ?? 0n) + delta);
  return net;
}

/**
 * The bounds a review confirms from a simulation: no more of an asset may leave than the simulation sent, and no less
 * of an asset may arrive than the simulation brought less the slippage, rounded in the wallet's disfavour (the minimum
 * is rounded up, so the bound is never looser than asked). `slippagePpb` is parts per billion, 0 to 1,000,000,000.
 * Cost: one pass over the n changes to net them by asset, O(n) time, O(a) space for the a distinct assets.
 */
export function boundsFrom(simulated: readonly BalanceChange[], slippagePpb: bigint): Bounds {
  if (slippagePpb < 0n || slippagePpb > PPB)
    throw new RangeError('slippage is between 0 and 1,000,000,000 parts per billion');
  return [...netOf(simulated)].flatMap(([asset, delta]) => {
    if (delta === 0n) return [];
    if (delta < 0n) return [{ asset, maxOut: -delta, minIn: 0n }];
    const kept = PPB - slippagePpb;
    return [{ asset, maxOut: 0n, minIn: (delta * kept + PPB - 1n) / PPB }];
  });
}

/**
 * Checks a simulation against the bounds the user confirmed. An asset leaves only if the bounds name it and then by no
 * more than `maxOut`; an asset the bounds expect to arrive must arrive at least `minIn`. An asset the bounds do not name
 * may arrive (airdrops, refunds) but never leave. Returns the first refusal, or nothing when every bound holds.
 * Cost: for n changes and b bounds, one pass to net the changes and one over each of the net assets and of the bounds,
 * O(n + b) time and O(n + b) space (two maps).
 */
export function checkBounds(bounds: Bounds, changes: readonly BalanceChange[]): BoundsRefusal | undefined {
  const net = netOf(changes);
  const named = new Map<Asset, AssetBound>();
  // Every confirmed cap holds, including when callers supply several bounds for one asset.
  for (const bound of bounds) {
    const previous = named.get(bound.asset);
    if (!previous || bound.maxOut < previous.maxOut) named.set(bound.asset, bound);
  }
  for (const [asset, delta] of net) {
    if (delta >= 0n) continue;
    const bound = named.get(asset);
    if (!bound) return { reason: 'unexpected-outflow', asset, out: -delta };
    if (-delta > bound.maxOut) return { reason: 'outflow-over-bound', asset, out: -delta, maxOut: bound.maxOut };
  }
  for (const { asset, minIn } of bounds) {
    const arrived = net.get(asset) ?? 0n;
    if (minIn > 0n && arrived < minIn)
      return { reason: 'inflow-under-bound', asset, in: arrived > 0n ? arrived : 0n, minIn };
  }
  return undefined;
}
