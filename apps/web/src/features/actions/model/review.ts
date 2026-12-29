import { compareRatios, parseRatio } from '@invictus/core';
import type { OperationReview } from '@invictus/schemas';

/** Why a review cannot be confirmed here as it stands, or null. A setting never lifts any of these. */
export const reviewProblem = (review: OperationReview): string | null => {
  const [block] = review.blocks;
  if (block) return block.reason;
  if (review.walletBusy) return 'Another operation is using this wallet; wait until it ends';
  // Fail closed until the terminal asks for it: the API would refuse the confirmation without it. A step-up is asked at
  // confirm (`stepUp`).
  if (review.mfaRequired) return 'This needs your second factor, which is not available here yet';
  return null;
};

/**
 * Why the user's own gas limit stops a review, or null: the review's network fee must be exact and within it. Off,
 * it stops nothing; a fee that is not exact cannot be checked against it, so it stops the review.
 */
export const limitProblem = (review: OperationReview, maxGasUsd: string): string | null => {
  if (maxGasUsd === 'off') return null;
  const fee = review.fees.networkUsd;
  if (fee.status !== 'exact')
    return 'The network fee is not exact, so your gas limit cannot be checked (Settings, Gas)';
  return compareRatios(parseRatio(fee.value), parseRatio(maxGasUsd)) > 0
    ? `The network fee of $${fee.value} is above your limit of $${maxGasUsd} (Settings, Gas)`
    : null;
};
