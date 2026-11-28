import type { SolanaLeaf } from './decode.ts';
import {
  associatedTokenProgram,
  computeBudgetProgram,
  meteoraDammProgram,
  meteoraDlmmProgram,
  raydiumClmmProgram,
  raydiumCpmmProgram,
  systemProgram,
  tokenProgram,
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
  /** The token accounts the transaction creates for the wallet before the swap, each with its mint. */
  created: Readonly<Record<string, string>>;
  /** The wallet's SOL moved into the input account and synced before the swap (wrapped SOL), lamports; else 0. */
  funded: bigint;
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
 * Reads decoded leaves as one swap by `wallet`. Beside it may sit a compute budget, the creation of a token account
 * the swap uses (payer and owner the wallet), and a wrapped SOL funding (the wallet's SOL into the swap's input
 * account, then a sync of it); any other instruction is another act and refuses the transaction, as do a swap whose
 * signer is not the wallet, a second swap, and an exact-out swap (whose bound is not an amount out).
 */
export function swapIntent(leaves: readonly SolanaLeaf[], wallet: string): SolanaIntent {
  const swaps = leaves.filter(isSwap);
  const [swap, second] = swaps;
  if (swap === undefined) {
    const other = leaves.find((leaf) => leaf.program !== computeBudgetProgram.address);
    return other
      ? { ok: false, reason: 'other-instruction', index: other.index }
      : { ok: false, reason: 'no-swap', index: null };
  }
  if (second !== undefined) return { ok: false, reason: 'several-swaps', index: second.index };

  const a = swap.args as Args;
  if (swap.program === raydiumClmmProgram.address && a.isBaseInput !== true)
    return { ok: false, reason: 'exact-out-swap', index: swap.index };
  const signer = (a.payer ?? a.user) as string;
  if (signer !== wallet) return { ok: false, reason: 'other-signer', index: swap.index };
  const inputAccount = (a.inputAccount ?? a.userInAccount) as string;
  const outputAccount = (a.outputAccount ?? a.userOutAccount) as string;

  // Beside the swap: a compute budget; the creation of a token account for the wallet that the swap uses; and, for a
  // wrapped SOL input, the wallet's own SOL moved into that input account and synced. Nothing else may move value.
  const created: Record<string, string> = {};
  let moved = 0n;
  let synced = false;
  for (const leaf of leaves) {
    if (leaf === swap || leaf.program === computeBudgetProgram.address) continue;
    const x = leaf.args as Args;
    if (leaf.program === associatedTokenProgram.address && leaf.name === 'createIdempotent') {
      if (x.payer !== wallet || x.owner !== wallet || (x.account !== inputAccount && x.account !== outputAccount))
        return { ok: false, reason: 'other-instruction', index: leaf.index };
      created[x.account as string] = x.mint as string;
    } else if (leaf.program === systemProgram.address && leaf.name === 'transfer') {
      if (x.from !== wallet || x.to !== inputAccount)
        return { ok: false, reason: 'other-instruction', index: leaf.index };
      moved += x.lamports as bigint;
    } else if (leaf.program === tokenProgram.address && leaf.name === 'syncNative') {
      if (x.account !== inputAccount) return { ok: false, reason: 'other-instruction', index: leaf.index };
      synced = true;
    } else return { ok: false, reason: 'other-instruction', index: leaf.index };
  }
  return {
    ok: true,
    swap: {
      program: swap.program,
      pool: a.pool as string,
      wallet,
      inputAccount,
      outputAccount,
      amountIn: (a.amountIn ?? a.amount) as bigint,
      minimumAmountOut: (a.minimumAmountOut ?? a.otherAmountThreshold) as bigint,
      created,
      funded: synced ? moved : 0n,
    },
  };
}
