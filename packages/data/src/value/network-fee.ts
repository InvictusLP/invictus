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
 * price. Only an `exact` price produces a valuation; any other price makes it `unavailable`. It is as old as
 * the fee or the price, whichever is older. Exact: no float, no rounding. O(1).
 */
export const networkFeeUsd = (input: NetworkFeeInput): Measured<Ratio> => {
  if (input.gasUnits < 0n) throw new RangeError('Negative gas units');
  if (input.feePerGas < 0n) throw new RangeError('Negative fee per gas');
  const amount = createAmount(input.gasUnits * input.feePerGas, input.nativeDecimals);
  if (input.nativePrice.status === 'stale') return { status: 'unavailable', reason: 'a token price is stale' };
  return usdFigure([
    {
      amount,
      amountObservedAt: input.feeObservedAt,
      price: input.nativePrice,
    },
  ]);
};
