import type { LbPair } from './pool.ts';

const FEE_PRECISION = 1_000_000_000n;
const MAX_FEE_RATE = 100_000_000n;
const BASIS_POINTS = 10_000n;

/** The pool's base fee rate in parts per `FEE_PRECISION`. */
export const baseFee = ({ parameters: p, binStep }: Pick<LbPair, 'parameters' | 'binStep'>): bigint =>
  BigInt(p.baseFactor) * BigInt(binStep) * 10n * 10n ** BigInt(p.baseFeePowerFactor);

/** The variable fee for a volatility accumulator, rounded up as the program does. */
export function variableFee(
  { parameters: p, binStep }: Pick<LbPair, 'parameters' | 'binStep'>,
  volatility: number,
): bigint {
  if (p.variableFeeControl === 0) return 0n;
  const square = (BigInt(volatility) * BigInt(binStep)) ** 2n;
  return (BigInt(p.variableFeeControl) * square + 99_999_999_999n) / 100_000_000_000n;
}

/** Base plus variable fee, capped at 10% (`MAX_FEE_RATE`). */
export const totalFee = (pair: Pick<LbPair, 'parameters' | 'binStep'>, volatility: number): bigint => {
  const rate = baseFee(pair) + variableFee(pair, volatility);
  return rate < MAX_FEE_RATE ? rate : MAX_FEE_RATE;
};

/** The fee to add on top of `amount` (the amount is before the fee): ceil(amount · rate / (1 − rate)). */
export const feeOnAmount = (amount: bigint, rate: bigint): bigint => {
  const denominator = FEE_PRECISION - rate;
  return (amount * rate + denominator - 1n) / denominator;
};

/** The fee inside `amountWithFees`: ceil(amount · rate). */
export const feeInAmount = (amountWithFees: bigint, rate: bigint): bigint =>
  (amountWithFees * rate + FEE_PRECISION - 1n) / FEE_PRECISION;

export const protocolFee = (fee: bigint, protocolShare: number): bigint => (fee * BigInt(protocolShare)) / BASIS_POINTS;
