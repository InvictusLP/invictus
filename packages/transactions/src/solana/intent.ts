import type { SolanaLeaf } from './decode.ts';
import {
  computeBudgetProgram,
  meteoraDammProgram,
  meteoraDlmmProgram,
  raydiumClmmProgram,
  raydiumCpmmProgram,
} from './programs.ts';

/** The one swap a transaction makes, as its instruction states it. Amounts are base units. */
export type SwapIntent = Readonly<{
  program: string;
  pool: string;
  /** The wallet that signs and pays. Who owns the token accounts is for the simulation's balance changes to prove. */
  wallet: string;
  inputAccount: string;
  outputAccount: string;
  /** The exact amount in for an exact-in swap, the most in for an exact-out one (Raydium CLMM only). */
  amountIn: bigint;
  /** The least out the instruction accepts; 0 means it accepts anything, which a caller must refuse or bound. */
  minimumAmountOut: bigint;
}>;

export type SolanaIntentRefusalReason =
  | 'no-swap'
  | 'several-swaps'
  | 'other-instruction'
  | 'other-signer'
  | 'exact-out-swap';

export type SolanaIntent =
  | { ok: true; swap: SwapIntent }
  | { ok: false; reason: SolanaIntentRefusalReason; index: number | null };

/** The swap instructions of each listed program; any other instruction of these programs is another act. */
const SWAPS = new Map<string, string>([
  [raydiumCpmmProgram.address, 'swapBaseInput'],
  [raydiumClmmProgram.address, 'swapV2'],
  [meteoraDlmmProgram.address, 'swap2'],
  [meteoraDammProgram.address, 'swap'],
]);
const isSwap = (leaf: SolanaLeaf): boolean => SWAPS.get(leaf.program) === leaf.name;

type Args = Record<string, unknown>;

/**
 * Reads decoded leaves as one swap by `wallet`. Only a compute budget instruction may sit beside the swap: a
 * transfer or an approval in the same transaction is another act, not part of a swap, and refuses it. A swap whose
 * signer is not the wallet, a second swap, and an exact-out swap (whose bound is not an amount out) are refused.
 */
export function swapIntent(leaves: readonly SolanaLeaf[], wallet: string): SolanaIntent {
  const swaps = leaves.filter(isSwap);
  const other = leaves.find((leaf) => !isSwap(leaf) && leaf.program !== computeBudgetProgram.address);
  if (other) return { ok: false, reason: 'other-instruction', index: other.index };
  const [swap, second] = swaps;
  if (swap === undefined) return { ok: false, reason: 'no-swap', index: null };
  if (second !== undefined) return { ok: false, reason: 'several-swaps', index: second.index };

  const a = swap.args as Args;
  if (swap.program === raydiumClmmProgram.address && a.isBaseInput !== true)
    return { ok: false, reason: 'exact-out-swap', index: swap.index };
  const signer = (a.payer ?? a.user) as string;
  if (signer !== wallet) return { ok: false, reason: 'other-signer', index: swap.index };
  return {
    ok: true,
    swap: {
      program: swap.program,
      pool: a.pool as string,
      wallet,
      inputAccount: (a.inputAccount ?? a.userInAccount) as string,
      outputAccount: (a.outputAccount ?? a.userOutAccount) as string,
      amountIn: (a.amountIn ?? a.amount) as bigint,
      minimumAmountOut: (a.minimumAmountOut ?? a.otherAmountThreshold) as bigint,
    },
  };
}
