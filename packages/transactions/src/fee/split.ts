const BILLION = 1_000_000_000n;

/** An amount split into the platform's fee and what the user keeps; `fee + net` is the amount, to the base unit. */
export type FeeSplit = Readonly<{ fee: bigint; net: bigint }>;

/**
 * The fee on `amount` base units at `rateBillionths` parts per billion (0 to 1,000,000,000), rounded down to the base
 * unit so the user is never charged more than the rate, the rest going to the user. A rate of 0 charges nothing.
 * Throws on a negative amount or a rate outside its range, which no review may carry. O(1).
 */
export function feeOf(amount: bigint, rateBillionths: bigint): FeeSplit {
  if (amount < 0n) throw new RangeError('An amount to charge a fee on is not negative');
  if (rateBillionths < 0n || rateBillionths > BILLION) {
    throw new RangeError('A fee rate is between 0 and 1,000,000,000 parts per billion');
  }
  const fee = (amount * rateBillionths) / BILLION;
  return { fee, net: amount - fee };
}
