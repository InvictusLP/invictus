import type { Address } from 'viem';
import type { Hex, Leaf } from '../decode/call.ts';
import type { ApproveCall } from '../decode/erc20.ts';
import type { PositionCall } from '../decode/position-manager.ts';

/** One act on one position, read back from the calls that make it. Amounts are base units. */
export type PositionStep = Readonly<{ manager: Hex }> &
  (
    | Readonly<{
        kind: 'create';
        token0: Address;
        token1: Address;
        tickLower: number;
        tickUpper: number;
        amount0Desired: bigint;
        amount1Desired: bigint;
        amount0Min: bigint;
        amount1Min: bigint;
        deadline: bigint;
        /** The pool's fee level: the fee in parts per million, or the tick spacing, by the manager's family. */
        fee: number | null;
        tickSpacing: number | null;
        /** The pool's starting price, Slipstream only. */
        sqrtPriceX96: bigint | null;
      }>
    | Readonly<{
        kind: 'add';
        tokenId: bigint;
        amount0Desired: bigint;
        amount1Desired: bigint;
        amount0Min: bigint;
        amount1Min: bigint;
        deadline: bigint;
      }>
    | Readonly<{ kind: 'collect'; tokenId: bigint; amount0Max: bigint; amount1Max: bigint }>
    /** Takes liquidity out and collects what is owed to the position, up to the bounds. */
    | Readonly<{
        kind: 'decrease' | 'close';
        tokenId: bigint;
        liquidity: bigint;
        amount0Min: bigint;
        amount1Min: bigint;
        deadline: bigint;
        amount0Max: bigint;
        amount1Max: bigint;
      }>
  );

export type IntentRefusalReason =
  /** The calls are not one of the acts above, in the order that makes one. */
  | 'unrecognised'
  /** A manager would pay an address other than the wallet. */
  | 'payee'
  /** An allowance that is not the exact amount of the act it precedes, goes to another spender, or is not used. */
  | 'approval'
  /** A call carries native value, which no act here uses. */
  | 'native-value';

export type Intent =
  | { ok: true; steps: readonly PositionStep[] }
  | { ok: false; refusal: Readonly<{ reason: IntentRefusalReason; path: readonly number[] }> };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What a contract of a decoded tree is: a position manager, or a token that may be approved for one. */
export type ContractRole = 'manager' | 'token';

/**
 * Reads the leaves of a decoded call tree back as the acts they make on positions, in order: `mint` creates, a lone
 * `increaseLiquidity` adds, a lone `collect` collects, `decreaseLiquidity` then `collect` decreases, and those two then
 * `burn` close, each act on one position. Every payee must be the wallet (a `collect` to the zero address would leave
 * the fees in the manager). A `create` or `add` is preceded by exact approvals to its manager, one for each amount it
 * asks for (a `create` names the token of each; an `add` is in a position whose pool tokens the caller gives), and no approval
 * is left over. Anything else, a leaf of another contract included, refuses the whole transaction. `roleOf` says which
 * contracts produced which calls, so a leaf's arguments are read only when they are what the contract makes. The steps keep every bound, level and deadline the calls carry. O(n).
 */
export function positionIntent(
  leaves: readonly Leaf[],
  wallet: Address,
  roleOf: (chain: string, address: Hex) => ContractRole | undefined,
  /** The two tokens of the pool a position is in, token0 first; undefined when they are not known. */
  poolTokens: (chain: string, manager: Hex, tokenId: bigint) => readonly [Address, Address] | undefined,
): Intent {
  const refuse = (reason: IntentRefusalReason, leaf: Leaf | undefined): Intent => ({
    ok: false,
    refusal: { reason, path: leaf?.path ?? [] },
  });
  const calls: { leaf: Leaf; call: PositionCall | ApproveCall }[] = [];
  for (const leaf of leaves) {
    const role = roleOf(leaf.chain, leaf.to);
    if (!role) return refuse('unrecognised', leaf);
    if (leaf.value !== 0n) return refuse('native-value', leaf);
    const call = leaf.args as PositionCall | ApproveCall;
    // A token may only approve and a manager may only make position calls, whatever the registry decoded there.
    if ((role === 'token') !== (call.name === 'approve')) return refuse('unrecognised', leaf);
    calls.push({ leaf, call });
  }

  const steps: PositionStep[] = [];
  let pending: { leaf: Leaf; call: ApproveCall }[] = [];
  /** Refuses unless the approvals before an act on `manager` are exactly the ones it needs; none is carried over. */
  const settle = (manager: Hex, needs: readonly { token?: Address; amount: bigint }[], act: Leaf) => {
    const blame = pending[0]?.leaf ?? act;
    const used = new Set<number>();
    for (const { token, amount } of needs) {
      if (amount === 0n) continue;
      const at = pending.findIndex(
        ({ leaf, call }, index) =>
          !used.has(index) &&
          call.amount === amount &&
          same(call.spender, manager) &&
          (token === undefined || same(leaf.to, token)),
      );
      if (at >= 0) used.add(at);
      else {
        pending = [];
        return refuse('approval', blame);
      }
    }
    const exact = used.size === pending.length;
    pending = [];
    return exact ? undefined : refuse('approval', blame);
  };
  for (let i = 0; i < calls.length; ) {
    const first = calls[i];
    if (!first) break;
    const { leaf, call } = first;
    const manager = leaf.to;
    if (call.name === 'approve') {
      pending.push({ leaf, call });
      i += 1;
      continue;
    }
    if (pending.length > 0 && call.name !== 'mint' && call.name !== 'increaseLiquidity')
      return refuse('approval', pending[0]?.leaf);
    const next = (offset: number) => {
      const found = calls[i + offset];
      return found && found.leaf.to === manager ? (found.call as PositionCall) : undefined;
    };
    if (call.name === 'mint') {
      if (!same(call.recipient, wallet)) return refuse('payee', leaf);
      const unapproved = settle(
        manager,
        [
          { token: call.token0, amount: call.amount0Desired },
          { token: call.token1, amount: call.amount1Desired },
        ],
        leaf,
      );
      if (unapproved) return unapproved;
      const { name: _, recipient: __, ...rest } = call;
      steps.push({ manager, kind: 'create', ...rest });
      i += 1;
    } else if (call.name === 'increaseLiquidity') {
      const tokens = poolTokens(leaf.chain, manager, call.tokenId);
      if (!tokens) return refuse('unrecognised', leaf);
      const unapproved = settle(
        manager,
        [
          { token: tokens[0], amount: call.amount0Desired },
          { token: tokens[1], amount: call.amount1Desired },
        ],
        leaf,
      );
      if (unapproved) return unapproved;
      const { name: _, ...rest } = call;
      steps.push({ manager, kind: 'add', ...rest });
      i += 1;
    } else if (call.name === 'collect') {
      if (!same(call.recipient, wallet)) return refuse('payee', leaf);
      steps.push({
        manager,
        kind: 'collect',
        tokenId: call.tokenId,
        amount0Max: call.amount0Max,
        amount1Max: call.amount1Max,
      });
      i += 1;
    } else if (call.name === 'decreaseLiquidity') {
      const collect = next(1);
      if (collect?.name !== 'collect' || collect.tokenId !== call.tokenId) return refuse('unrecognised', leaf);
      if (!same(collect.recipient, wallet)) return refuse('payee', calls[i + 1]?.leaf);
      const burn = next(2);
      const closes = burn?.name === 'burn' && burn.tokenId === call.tokenId;
      const { liquidity, amount0Min, amount1Min, tokenId, deadline } = call;
      const { amount0Max, amount1Max } = collect;
      steps.push({
        manager,
        kind: closes ? 'close' : 'decrease',
        tokenId,
        liquidity,
        amount0Min,
        amount1Min,
        deadline,
        amount0Max,
        amount1Max,
      });
      i += closes ? 3 : 2;
    } else {
      return refuse('unrecognised', leaf);
    }
  }
  return pending.length > 0 ? refuse('approval', pending[0]?.leaf) : { ok: true, steps };
}
