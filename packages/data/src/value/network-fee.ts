import type { Measured } from '@invictus/contracts';
import { createAmount, type Ratio } from '@invictus/core';
import { usdFigure } from './figure.ts';

export type NetworkFeeInput = Readonly<{
  /** Gas units of the transaction. */
  gasUnits: bigint;
  /** Wei per unit of gas: the base fee plus the priority fee. */
  feePerGas: bigint;
  /** When the fee was read. */
  feeObservedAt: number;
  nativeDecimals: number;
  /** USD per whole native token. */
  nativePrice: Measured<Ratio>;
}>;

/**
 * What a transaction costs on the network in USD: gas units times the fee per unit, valued at the native token's
 * price. A price that is not `exact` or `stale` makes it `unavailable`; it is as old as the fee or the price,
 * whichever is older. Exact: no float, no rounding. O(1).
 */
export const networkFeeUsd = (input: NetworkFeeInput): Measured<Ratio> => {
  if (input.gasUnits < 0n) throw new RangeError('Negative gas units');
  if (input.feePerGas < 0n) throw new RangeError('Negative fee per gas');
  return usdFigure([
    {
      amount: createAmount(input.gasUnits * input.feePerGas, input.nativeDecimals),
      amountObservedAt: input.feeObservedAt,
      price: input.nativePrice,
    },
  ]);
};
