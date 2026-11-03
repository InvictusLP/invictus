import type { Measured } from '@invictus/contracts';
import { compareRatios, createRatio, divideRatios, type Ratio, subtractRatios } from '@invictus/core';

/**
 * Our price against a provider's. Within `tolerance` (a ratio, 0.005 for 0.5%) ours stands; beyond it the price is
 * `disputed` with both values. A provider price of zero is no price and leaves ours.
 */
export function reconcile(
  ours: Readonly<{ value: Ratio; observedAt: number }>,
  provider: Readonly<{ value: Ratio; source: string }>,
  tolerance: Ratio,
): Measured<Ratio> {
  if (provider.value.numerator <= 0n) return { status: 'exact', ...ours };
  const gap = divideRatios(subtractRatios(ours.value, provider.value), provider.value);
  const distance = gap.numerator < 0n ? createRatio(-gap.numerator, gap.denominator) : gap;
  if (compareRatios(distance, tolerance) <= 0) return { status: 'exact', ...ours };
  return {
    status: 'disputed',
    values: [
      { value: ours.value, source: 'own' },
      { value: provider.value, source: provider.source },
    ],
    observedAt: ours.observedAt,
  };
}
