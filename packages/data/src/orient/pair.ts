import { compareRatios, type Ratio, type TokenIdentity } from '@invictus/core';
import { fromBase58 } from '@invictus/protocols';
import { assetKey } from '../registry/token.ts';

export const ANCHOR_TIERS = ['stable', 'native', 'hub', 'index_fund', 'equity'] as const;
export type AnchorTier = (typeof ANCHOR_TIERS)[number];

export type OrientationReason =
  | 'anchor_tier'
  | 'anchor_rank'
  | 'usd_reachability'
  | 'usd_hop_distance'
  | 'verified_liquidity'
  | 'active_pool_count'
  | 'address_order';

/** What decides which token of a pair quotes the other. `hopDistance` is null when no USD route is within 2 hops. */
export type Candidate = Readonly<{
  token: TokenIdentity;
  anchor: Readonly<{ tier: AnchorTier; rank: number }> | null;
  hopDistance: 0 | 1 | 2 | null;
  liquidityUsd: Ratio;
  activePools: number;
}>;

export type Orientation = Readonly<{ quote: TokenIdentity; base: TokenIdentity; reason: OrientationReason }>;

export type OrientationChange = Readonly<{
  oldQuote: TokenIdentity;
  newQuote: TokenIdentity;
  registryVersion: number;
}>;

function sign(value: number): -1 | 0 | 1 {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

/** -1 when only `a` has the property, 1 when only `b` does. */
function onlyOne(a: boolean, b: boolean): -1 | 0 | 1 {
  return a === b ? 0 : a ? -1 : 1;
}

function addressOrder(a: TokenIdentity, b: TokenIdentity): -1 | 1 {
  const aKey = assetKey(a);
  const bKey = assetKey(b);
  if (aKey === bKey) throw new RangeError('Candidates are the same token');
  if (a.chain === b.chain && a.kind === 'mint' && b.kind === 'mint') {
    const left = fromBase58(a.value);
    const right = fromBase58(b.value);
    if (!left || !right) throw new RangeError('Invalid mint');
    if (left.length !== right.length) return left.length < right.length ? -1 : 1;
    for (const [i, byte] of left.entries()) {
      const other = right[i];
      if (other !== undefined && byte !== other) return byte < other ? -1 : 1;
    }
  }
  return aKey < bKey ? -1 : 1;
}

/** Negative when `a` ranks as the quote; the first differing field decides and names the reason. */
function decide(a: Candidate, b: Candidate): { order: -1 | 1; reason: OrientationReason } {
  const byAddress = addressOrder(a.token, b.token);
  const steps: [OrientationReason, -1 | 0 | 1][] = [
    [
      'anchor_tier',
      a.anchor && b.anchor
        ? sign(ANCHOR_TIERS.indexOf(a.anchor.tier) - ANCHOR_TIERS.indexOf(b.anchor.tier))
        : onlyOne(a.anchor !== null, b.anchor !== null),
    ],
    ['anchor_rank', a.anchor && b.anchor ? sign(a.anchor.rank - b.anchor.rank) : 0],
    ['usd_reachability', onlyOne(a.hopDistance !== null, b.hopDistance !== null)],
    ['usd_hop_distance', sign((a.hopDistance ?? 0) - (b.hopDistance ?? 0))],
    ['verified_liquidity', -compareRatios(a.liquidityUsd, b.liquidityUsd) as -1 | 0 | 1],
    ['active_pool_count', sign(b.activePools - a.activePools)],
    ['address_order', byAddress],
  ];
  for (const [reason, order] of steps) if (order !== 0) return { order, reason };
  throw new RangeError('Candidates tie on every field');
}

/** Orients a pair once, with the field that decided. O(1). */
export function orient(a: Candidate, b: Candidate): Orientation {
  const { order, reason } = decide(a, b);
  return order < 0 ? { quote: a.token, base: b.token, reason } : { quote: b.token, base: a.token, reason };
}

/**
 * Orients again after a registry change. A different quote returns the `orientation_changes` record; the caller
 * appends it and recomputes the derived figures. The same quote returns no change.
 */
export function reorient(
  current: Orientation,
  a: Candidate,
  b: Candidate,
  registryVersion: number,
): { orientation: Orientation; change: OrientationChange | null } {
  const orientation = orient(a, b);
  const same = orientation.quote.value === current.quote.value && orientation.quote.chain === current.quote.chain;
  return {
    orientation,
    change: same ? null : { oldQuote: current.quote, newQuote: orientation.quote, registryVersion },
  };
}
