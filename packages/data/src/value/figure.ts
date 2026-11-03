import type { Measured } from '@invictus/contracts';
import { type Amount, addRatios, createRatio, type Ratio } from '@invictus/core';
import { amountUsd } from './usd.ts';

export type Input = Readonly<{ amount: Amount; amountObservedAt: number; price: Measured<Ratio> }>;

/**
 * A USD figure (a pool's TVL, a position's worth) from raw amounts and token prices, computed where it is read. It is
 * as old as its oldest input and `stale` when any price is. A price that is not `exact` or `stale` makes the figure
 * `unavailable`: a partial sum is never shown. O(inputs).
 */
export function usdFigure(inputs: readonly Input[]): Measured<Ratio> {
  if (inputs.length === 0) return { status: 'unavailable', reason: 'no inputs' };
  let total = createRatio(0n, 1n);
  let observedAt = Number.POSITIVE_INFINITY;
  let stale = false;
  for (const input of inputs) {
    const { price } = input;
    if (price.status !== 'exact' && price.status !== 'stale')
      return {
        status: 'unavailable',
        reason: price.status === 'unavailable' ? price.reason : `a token price is ${price.status}`,
      };
    stale ||= price.status === 'stale';
    observedAt = Math.min(observedAt, input.amountObservedAt, price.observedAt);
    total = addRatios(total, amountUsd(input.amount, price.value));
  }
  return { status: stale ? 'stale' : 'exact', value: total, observedAt };
}
