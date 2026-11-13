import type { CpmmConfig } from './pool.ts';
import type { CpmmSwap } from './swap-event.ts';

const PARTS = 1_000_000n;

/**
 * The reserves a swap left, per mint, from what its event states it ran against. The input vault gains the input less
 * the protocol and fund shares of the trade fee (and the creator fee when taken on the input); the output vault loses
 * the output the trader got plus the creator fee when taken on the output. Fees held by the pool are not reserves.
 * Only an input-fixed swap is derived: the fee split of an output-fixed one is not checked against real swaps.
 */
export function reservesAfterSwap(
  swap: CpmmSwap,
  config: Pick<CpmmConfig, 'protocolFeeRate' | 'fundFeeRate'>,
): Readonly<{ input: bigint; output: bigint }> | undefined {
  if (!swap.baseInput || swap.inputTransferFee !== 0n || swap.outputTransferFee !== 0n) return undefined;
  const protocol = (swap.tradeFee * config.protocolFeeRate) / PARTS;
  const fund = (swap.tradeFee * config.fundFeeRate) / PARTS;
  const creatorIn = swap.creatorFeeOnInput ? swap.creatorFee : 0n;
  const creatorOut = swap.creatorFeeOnInput ? 0n : swap.creatorFee;
  const input = swap.inputVaultBefore + swap.inputAmount - protocol - fund - creatorIn;
  const output = swap.outputVaultBefore - swap.outputAmount - creatorOut;
  return input < 0n || output < 0n ? undefined : { input, output };
}
