/** What a maintainer set for one account: no fee at all, or its own rate in parts per billion. */
export type RateOverride = Readonly<{ exempt: true } | { exempt: false; rateBillionths: bigint }>;

/**
 * The rate to charge: the account's own override when it has one, before the schedule's rate. An exemption is rate 0;
 * a custom rate stands as set, above or below the schedule. The result is still checked by `feeOf`, which refuses a
 * rate outside 0 to 1,000,000,000. O(1).
 */
export const chargeRate = (override: RateOverride | undefined, scheduleBillionths: bigint): bigint => {
  if (override === undefined) return scheduleBillionths;
  return override.exempt ? 0n : override.rateBillionths;
};
