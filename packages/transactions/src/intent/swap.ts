import type { Address } from 'viem';
import type { Hex, Leaf } from '../decode/call.ts';
import type { ApproveCall } from '../decode/erc20.ts';
import type { SwapCall } from '../decode/swap-router.ts';
import { type Bounds, boundsFrom } from '../simulate/bounds.ts';

/** One swap, read back from the calls that make it. Amounts are base units. */
export type SwapStep = Readonly<{
  router: Hex;
  mode: SwapCall['mode'];
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  deadline: bigint;
  /** The exact amount of `tokenIn` (exact-in) or of `tokenOut` (exact-out). */
  amount: bigint;
  /** At least this much `tokenOut` (exact-in), or at most this much `tokenIn` (exact-out). */
  bound: bigint;
  sqrtPriceLimitX96: bigint;
}>;

export type SwapRefusalReason =
  /** The calls are not a run of approve-then-swap pairs, or a call is of a contract that is not what its call needs. */
  | 'unrecognised'
  /** The router would pay an address other than the wallet. */
  | 'payee'
  /** The allowance before a swap is not the exact amount it may spend, of its input token, to its router. */
  | 'approval'
  /** A call carries native value, which a token swap does not use. */
  | 'native-value';

export type SwapIntent =
  | { ok: true; steps: readonly SwapStep[] }
  | { ok: false; refusal: Readonly<{ reason: SwapRefusalReason; path: readonly number[] }> };

export type SwapRole = 'router' | 'token';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Reads the leaves of a decoded call tree back as swaps. Each swap is preceded by exactly one approval of the swap's
 * input token to its router, for exactly the most the swap may spend (`amount` of an exact-in swap, `bound` of an
 * exact-out one); the router must pay the wallet; no allowance is left over and no call carries native value. A leaf
 * of any other shape, or of a contract in a role that cannot make it, refuses the whole transaction. O(n).
 */
export function swapIntent(
  leaves: readonly Leaf[],
  wallet: Address,
  roleOf: (chain: string, address: Hex) => SwapRole | undefined,
): SwapIntent {
  const refuse = (reason: SwapRefusalReason, leaf: Leaf | undefined): SwapIntent => ({
    ok: false,
    refusal: { reason, path: leaf?.path ?? [] },
  });
  if (leaves.length === 0) return refuse('unrecognised', undefined);
  const steps: SwapStep[] = [];
  let approval: { leaf: Leaf; call: ApproveCall } | undefined;
  for (const leaf of leaves) {
    const role = roleOf(leaf.chain, leaf.to);
    if (!role) return refuse('unrecognised', leaf);
    if (leaf.value !== 0n) return refuse('native-value', leaf);
    const call = leaf.args as ApproveCall | SwapCall;
    if (call.name === 'approve') {
      // A token only approves, and one approval stands for one swap.
      if (role !== 'token' || approval) return refuse(approval ? 'approval' : 'unrecognised', approval?.leaf ?? leaf);
      approval = { leaf, call };
      continue;
    }
    if (role !== 'router' || (call.name !== 'exactInputSingle' && call.name !== 'exactOutputSingle'))
      return refuse('unrecognised', leaf);
    if (!same(call.recipient, wallet)) return refuse('payee', leaf);
    const maxIn = call.mode === 'exact-in' ? call.amount : call.bound;
    if (
      !approval ||
      !same(approval.leaf.to, call.tokenIn) ||
      !same(approval.call.spender, leaf.to) ||
      approval.call.amount !== maxIn
    )
      return refuse('approval', approval?.leaf ?? leaf);
    approval = undefined;
    steps.push({
      router: leaf.to,
      mode: call.mode,
      tokenIn: call.tokenIn,
      tokenOut: call.tokenOut,
      fee: call.fee,
      deadline: call.deadline,
      amount: call.amount,
      bound: call.bound,
      sqrtPriceLimitX96: call.sqrtPriceLimitX96,
    });
  }
  if (approval) return refuse('approval', approval.leaf);
  return { ok: true, steps };
}

/**
 * The bounds the wallet may be held to for these swaps, from the worst the calls allow: each spends at most its
 * input maximum and brings at least its output minimum. Amounts of one token net across steps, since only the net
 * reaches the wallet. O(n).
 */
export function swapBounds(steps: readonly SwapStep[]): Bounds {
  return boundsFrom(
    steps.flatMap((step) => {
      const maxIn = step.mode === 'exact-in' ? step.amount : step.bound;
      const minOut = step.mode === 'exact-in' ? step.bound : step.amount;
      return [
        { asset: step.tokenIn.toLowerCase() as Hex, delta: -maxIn },
        { asset: step.tokenOut.toLowerCase() as Hex, delta: minOut },
      ];
    }),
    0n,
  );
}
