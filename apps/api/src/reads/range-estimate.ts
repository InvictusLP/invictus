import type { Measured, RangeEstimate, RangeEstimateQuery } from '@invictus/contracts';
import { compareRatios, createRatio, formatRatio, parseRatio, type Ratio } from '@invictus/core';
import { type RangeReplay, type ReplaySwap, replayRange } from '@invictus/data';
import { MAX_TICK, MIN_TICK, priceToTick } from '@invictus/protocols';

type Maybe<T> = T | null;

/** What an estimate reads of one tick pool: its identity for the range, and the swaps the window replays. */
export type RangeRow = {
  family: string;
  tick_spacing: Maybe<number>;
  decimals0: Maybe<number>;
  decimals1: Maybe<number>;
  /** The pool's price base is token0; else token1. */
  base_is_token0: Maybe<boolean>;
  fee_ppb: Maybe<string>;
};

/** The state after the pool's last swap at or before the window's start. */
export type StartRow = { tick: Maybe<number>; sqrt_price: Maybe<string> };

export type SwapRow = {
  time: string;
  amount0: string;
  amount1: string;
  tick: Maybe<number>;
  sqrt_price: Maybe<string>;
  liquidity: Maybe<string>;
  fee_ppb: Maybe<string>;
};

/** Why the request itself cannot be estimated (400) or the stored data cannot back one (the answer is unavailable). */
export class BadRange extends Error {}
/** The pool cannot be replayed at all (503). */
export class NoReplay extends Error {}

export type RangeSettings = { swapDays: number; maxSwaps: number };

const toBig = (text: Maybe<string>): Maybe<bigint> => (text === null ? null : BigInt(text));
const inverse = (price: Ratio): Ratio => createRatio(price.denominator, price.numerator);
/** Floor and ceiling of a tick on the pool's spacing, for negative ticks too. */
const floorTo = (tick: number, spacing: number): number => Math.floor(tick / spacing) * spacing;
const ceilTo = (tick: number, spacing: number): number => Math.ceil(tick / spacing) * spacing;

/** The ticks of the asked prices (one base token in the quote token), widened to the pool's spacing. */
export function rangeTicks(row: RangeRow, query: RangeEstimateQuery): { tickLower: number; tickUpper: number } {
  const { tick_spacing: spacing, decimals0, decimals1, base_is_token0: baseIs0 } = row;
  if (spacing === null || decimals0 === null || decimals1 === null || baseIs0 === null)
    throw new NoReplay('The pool state or its token decimals are not stored yet');
  const [low, high] = [parseRatio(query.low), parseRatio(query.high)];
  if (low.numerator <= 0n || compareRatios(high, low) <= 0)
    throw new BadRange('The range must have a positive low below its high');
  const [low01, high01] = baseIs0 ? [low, high] : [inverse(high), inverse(low)];
  try {
    const lower = Math.max(floorTo(priceToTick(low01, decimals0, decimals1), spacing), MIN_TICK);
    const upper = Math.min(ceilTo(priceToTick(high01, decimals0, decimals1), spacing), MAX_TICK);
    return { tickLower: lower, tickUpper: upper > lower ? upper : lower + spacing };
  } catch (error) {
    if (error instanceof RangeError) throw new BadRange('The range is outside the prices the pool can have');
    throw error;
  }
}

/**
 * How the range would have done over the window: the stored swaps replayed (`replayRange`), written with four places
 * toward zero. Every figure is `unavailable` with the reason when the window cannot be replayed from what is stored: a
 * window longer than the days swaps are kept, no swap before it to start from, more swaps than one read holds, or a swap
 * without its stored liquidity. The notional deposit is one whole token1. Throws `BadRange` or `NoReplay`.
 */
export function rangeEstimate(
  row: RangeRow,
  start: Maybe<StartRow>,
  swaps: readonly SwapRow[],
  query: RangeEstimateQuery,
  window: { from: number; to: number },
  settings: RangeSettings,
): RangeEstimate {
  if (row.family !== 'tick') throw new NoReplay('This pool has no tick grid; its range is not estimated yet');
  const { tickLower, tickUpper } = rangeTicks(row, query);
  const { decimals1 } = row;
  const answer = ((): RangeReplay => {
    if (query.lookbackDays > settings.swapDays)
      return { state: 'unavailable', reason: `swaps are kept for ${settings.swapDays} days` };
    if (!start || start.tick === null || start.sqrt_price === null)
      return { state: 'unavailable', reason: 'the pool has no stored swap before the window to start from' };
    if (swaps.length > settings.maxSwaps)
      return { state: 'unavailable', reason: 'the window holds more swaps than one estimate replays' };
    const replayed: ReplaySwap[] = swaps.map((swap) => ({
      time: Number(swap.time),
      amount0: BigInt(swap.amount0),
      amount1: BigInt(swap.amount1),
      tick: swap.tick,
      sqrtPrice: toBig(swap.sqrt_price),
      liquidity: toBig(swap.liquidity),
      feePpb: toBig(swap.fee_ppb),
    }));
    return replayRange({
      start: { sqrtPrice: BigInt(start.sqrt_price), tick: start.tick },
      from: window.from,
      to: window.to,
      swaps: replayed,
      tickLower,
      tickUpper,
      notional: 10n ** BigInt(decimals1 as number),
      poolFeePpb: toBig(row.fee_ppb),
    });
  })();
  const figure = (pick: (exact: Extract<RangeReplay, { state: 'exact' }>) => Ratio): Measured<string> =>
    answer.state === 'exact'
      ? { status: 'exact', value: formatRatio(pick(answer), 4, 'toward-zero'), observedAt: window.to }
      : { status: 'unavailable', reason: answer.reason };
  return {
    low: query.low,
    high: query.high,
    lookbackDays: query.lookbackDays,
    label: 'estimate from past data',
    inRangePercent: figure((exact) => exact.inRangePercent),
    feeAprPercent: figure((exact) => exact.feeAprPercent),
    versusHoldPercent: figure((exact) => exact.versusHoldPercent),
    asOf: window.to,
  };
}
