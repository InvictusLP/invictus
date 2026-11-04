import type { Measured } from '@invictus/contracts';
import { createRatio, divideRatios, formatRatio, multiplyRatios, parseRatio, subtractRatios } from '@invictus/core';

type Maybe<T> = T | null;

export type Freshness = { readonly now: number; readonly staleAfter: number };

export const missing = (reason: string): Measured<never> => ({ status: 'unavailable', reason });

/** A stored figure read at `at` (Unix seconds): exact while fresh, stale past the bound, absent with its reason. */
export function figure<T>(
  value: Maybe<T>,
  at: Maybe<string>,
  reason: string,
  { now, staleAfter }: Freshness,
): Measured<T> {
  if (value === null || at === null) return missing(reason);
  const observedAt = Number(at);
  return { status: now - observedAt > staleAfter ? 'stale' : 'exact', value, observedAt };
}

/** `current` against `previous` in percent, to four places toward zero; no change is stated when there is no base. */
export function percentChange(current: Maybe<string>, previous: Maybe<string>): Maybe<string> {
  if (current === null || previous === null) return null;
  const base = parseRatio(previous);
  if (base.numerator === 0n) return null;
  const change = divideRatios(subtractRatios(parseRatio(current), base), base);
  return formatRatio(multiplyRatios(change, createRatio(100n, 1n)), 4, 'toward-zero');
}
