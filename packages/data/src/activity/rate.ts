import { compareRatios, createRatio, type Ratio } from '@invictus/core';

export type ActivityClass = 'busy' | 'active' | 'slow';

/** Everything here comes from settings through the caller. */
export type ActivityRules = Readonly<{
  /** Time constants of the fast and the slow rate, in seconds. */
  tauFastS: number;
  tauSlowS: number;
  /** Swaps a minute at which a pool is busy, and at which it is active (below: slow). */
  busyPerMin: number;
  activePerMin: number;
  /** A swap moving the price by this fraction, or an event moving liquidity by this fraction, makes the pool busy. */
  priceMove: Ratio;
  liquidityMove: Ratio;
  /** How long such a move keeps the pool busy, in milliseconds. */
  busyForMs: number;
  /** Trending: the fast rate is at least this many times the slow one, and is itself busy. */
  trendingFactor: number;
}>;

/**
 * Two exponentially decayed swap rates (swaps a second) and the end of the impact window. The rates are floats
 * because they are rates of events, never money; they are never stored or shown, only classed.
 */
export type Activity = Readonly<{ fast: number; slow: number; at: number; busyUntil: number }>;

/** A pool with no swaps yet, as of `at` (milliseconds). */
export const quiet = (at: number): Activity => ({ fast: 0, slow: 0, at, busyUntil: Number.NEGATIVE_INFINITY });

const decay = (rate: number, fromMs: number, toMs: number, tauS: number) =>
  rate * Math.exp(-(toMs - fromMs) / 1000 / tauS);

/** Both rates decayed to `now` without adding a swap. */
export const rates = (a: Activity, now: number, rules: ActivityRules) => ({
  fast: decay(a.fast, a.at, now, rules.tauFastS),
  slow: decay(a.slow, a.at, now, rules.tauSlowS),
});

/**
 * `fraction >= threshold` for |after − before| / before, exactly; a zero `before` is any move. Prices, liquidity and
 * thresholds are never negative, so a negative input is refused.
 */
export function movedBy(before: Ratio, after: Ratio, threshold: Ratio): boolean {
  if (before.numerator < 0n || after.numerator < 0n || threshold.numerator < 0n)
    throw new RangeError('movedBy takes non-negative ratios');
  if (before.numerator === 0n) return after.numerator !== 0n;
  const diff = createRatio(
    after.numerator * before.denominator - before.numerator * after.denominator,
    after.denominator * before.denominator,
  );
  const size = createRatio(diff.numerator < 0n ? -diff.numerator : diff.numerator, diff.denominator);
  return (
    compareRatios(
      size,
      createRatio(before.numerator * threshold.numerator, before.denominator * threshold.denominator),
    ) >= 0
  );
}

/**
 * Takes a swap at `at` (milliseconds, non-decreasing). `impact` says the swap moved the price or liquidity past the
 * rules' thresholds (see `movedBy`). O(1).
 */
export function onSwap(a: Activity, at: number, impact: boolean, rules: ActivityRules): Activity {
  if (at < a.at) throw new RangeError('time went backwards');
  const { fast, slow } = rates(a, at, rules);
  return {
    fast: fast + 1 / rules.tauFastS,
    slow: slow + 1 / rules.tauSlowS,
    at,
    busyUntil: impact ? Math.max(a.busyUntil, at + rules.busyForMs) : a.busyUntil,
  };
}

/** A liquidity change (Mint, Burn) can make the pool busy without being a swap; time is kept in order as for a swap. */
export function onImpact(a: Activity, at: number, rules: ActivityRules): Activity {
  if (at < a.at) throw new RangeError('time went backwards');
  return { ...rates(a, at, rules), at, busyUntil: Math.max(a.busyUntil, at + rules.busyForMs) };
}

const perMinute = (a: Activity, now: number, rules: ActivityRules) => {
  const { fast, slow } = rates(a, now, rules);
  return 60 * Math.max(fast, slow);
};

export function classOf(a: Activity, now: number, rules: ActivityRules): ActivityClass {
  if (a.busyUntil > now) return 'busy';
  const rate = perMinute(a, now, rules);
  return rate >= rules.busyPerMin ? 'busy' : rate >= rules.activePerMin ? 'active' : 'slow';
}

export function isTrending(a: Activity, now: number, rules: ActivityRules): boolean {
  const { fast, slow } = rates(a, now, rules);
  return fast >= rules.trendingFactor * slow && 60 * fast >= rules.busyPerMin;
}
