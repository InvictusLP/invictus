const BILLION = 1_000_000_000n;

/** A fee the platform charged once: `id` is its event key, `payer` the account that paid, `fee` in `token` base units. */
export type FeeEvent = Readonly<{ id: string; payer: string; token: string; fee: bigint }>;

/** Who referred whom: each account has at most one referrer, and the chain above any account ends. */
export type ReferralTree = ReadonlyMap<string, string>;

/** What each referrer earns, per token, in base units. */
export type Shares = ReadonlyMap<string, ReadonlyMap<string, bigint>>;

/** The referrers above `payer`, nearest first, at most `limit`; any cycle in the full chain throws. */
function referrersOf(payer: string, tree: ReferralTree, limit: number): string[] {
  const above: string[] = [];
  const visited = new Set([payer]);
  let at = tree.get(payer);
  while (at !== undefined) {
    if (visited.has(at)) throw new RangeError('A referral tree has no cycle and no self-referral');
    visited.add(at);
    if (above.length < limit) above.push(at);
    at = tree.get(at);
  }
  return above;
}

/**
 * The referral shares of a set of fee events: the referrer one level above a payer earns `ratesBillionths[0]` of each
 * fee, the next `[1]`, and so on, each rounded down to the base unit. The rates are parts per billion and sum to at
 * most 1,000,000,000, so the payouts of one fee never exceed it. An empty `ratesBillionths` pays nothing: rewards are
 * off until rates are set. Events are keyed by `id`: an event repeated with the same content counts once, and one
 * repeated with different content throws, so a replay or a redelivery gives equal shares, whatever the order.
 * O(ratesBillionths.length + events.length × (1 + max chain depth)) time, O(chain depth) traversal space;
 * payouts are bounded by the number of rates.
 */
export function referralShares(
  events: readonly FeeEvent[],
  tree: ReferralTree,
  ratesBillionths: readonly bigint[],
): Shares {
  let total = 0n;
  for (const rate of ratesBillionths) {
    if (rate < 0n) throw new RangeError('A share rate is not negative');
    total += rate;
  }
  if (total > BILLION) throw new RangeError('Share rates sum to at most 1,000,000,000 parts per billion');
  const seen = new Map<string, FeeEvent>();
  const shares = new Map<string, Map<string, bigint>>();
  for (const event of events) {
    if (event.fee < 0n) throw new RangeError('A fee is not negative');
    const before = seen.get(event.id);
    if (before) {
      if (before.payer !== event.payer || before.token !== event.token || before.fee !== event.fee) {
        throw new RangeError('A fee event key was seen twice with different content');
      }
      continue;
    }
    seen.set(event.id, event);
    for (const [level, referrer] of referrersOf(event.payer, tree, ratesBillionths.length).entries()) {
      const share = (event.fee * (ratesBillionths[level] ?? 0n)) / BILLION;
      if (share === 0n) continue;
      const byToken = shares.get(referrer) ?? new Map<string, bigint>();
      byToken.set(event.token, (byToken.get(event.token) ?? 0n) + share);
      shares.set(referrer, byToken);
    }
  }
  return shares;
}
