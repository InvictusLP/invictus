import { type Amount, createRatio, multiplyRatios, type Ratio } from '@invictus/core';

/** The USD worth of an amount at a USD price per whole token, exact. */
export function amountUsd(amount: Amount, price: Ratio): Ratio {
  return multiplyRatios(createRatio(amount.atoms, 10n ** BigInt(amount.decimals)), price);
}
