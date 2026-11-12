import type { SolanaLeaf } from './decode.ts';
import { computeBudgetProgram, meteoraDammProgram, meteoraDlmmProgram, raydiumClmmProgram } from './programs.ts';
import type { SolanaSimulation, SolanaSimulationPort } from './verify.ts';

/** One side of a pool: the wallet's token account for it and its mint, as the instruction names them. */
type Side = Readonly<{ account: string; mint: string }>;

/**
 * The one liquidity act a transaction makes, as its instruction states it. `bounds` are the instruction's own: the
 * most each side may be paid in (an add) or the least each may be paid out (a removal), null where it states none.
 */
export type LiquidityIntent = Readonly<{
  kind: 'add' | 'remove';
  program: string;
  pool: string;
  position: string;
  wallet: string;
  sides: readonly [Side, Side];
  bounds: readonly [bigint | null, bigint | null];
}>;

export type LiquidityIntentRefusalReason = 'no-liquidity' | 'several-liquidity' | 'other-instruction' | 'other-signer';

export type LiquidityIntentResult =
  | { ok: true; intent: LiquidityIntent }
  | { ok: false; reason: LiquidityIntentRefusalReason; index: number | null };

type Args = Record<string, unknown>;
type Reader = (a: Args) => Omit<LiquidityIntent, 'program' | 'wallet'> & { signer: string };

const pair = (a: Args, x: string, y: string, mx: string, my: string): LiquidityIntent['sides'] => [
  { account: a[x] as string, mint: a[mx] as string },
  { account: a[y] as string, mint: a[my] as string },
];

/** The liquidity instructions of each listed program, by name. Anything else of these programs is another act. */
const READERS = new Map<string, Reader>([
  [
    `${meteoraDlmmProgram.address}/addLiquidityByStrategy2`,
    (a) => ({
      kind: 'add',
      pool: a.pool as string,
      position: a.position as string,
      signer: a.sender as string,
      sides: pair(a, 'userTokenX', 'userTokenY', 'mintX', 'mintY'),
      bounds: [a.amountX as bigint, a.amountY as bigint],
    }),
  ],
  [
    `${meteoraDlmmProgram.address}/removeLiquidityByRange2`,
    (a) => ({
      kind: 'remove',
      pool: a.pool as string,
      position: a.position as string,
      signer: a.sender as string,
      sides: pair(a, 'userTokenX', 'userTokenY', 'mintX', 'mintY'),
      bounds: [null, null],
    }),
  ],
  [
    `${meteoraDammProgram.address}/addLiquidity`,
    (a) => ({
      kind: 'add',
      pool: a.pool as string,
      position: a.position as string,
      signer: a.owner as string,
      sides: pair(a, 'tokenAAccount', 'tokenBAccount', 'tokenAMint', 'tokenBMint'),
      bounds: [a.tokenAAmountThreshold as bigint, a.tokenBAmountThreshold as bigint],
    }),
  ],
  [
    `${meteoraDammProgram.address}/removeLiquidity`,
    (a) => ({
      kind: 'remove',
      pool: a.pool as string,
      position: a.position as string,
      signer: a.owner as string,
      sides: pair(a, 'tokenAAccount', 'tokenBAccount', 'tokenAMint', 'tokenBMint'),
      bounds: [a.tokenAAmountThreshold as bigint, a.tokenBAmountThreshold as bigint],
    }),
  ],
  [
    `${raydiumClmmProgram.address}/increaseLiquidityV2`,
    (a) => ({
      kind: 'add',
      pool: a.pool as string,
      position: a.personalPosition as string,
      signer: a.owner as string,
      sides: pair(a, 'tokenAccount0', 'tokenAccount1', 'mint0', 'mint1'),
      bounds: [a.amount0Max as bigint, a.amount1Max as bigint],
    }),
  ],
  [
    `${raydiumClmmProgram.address}/decreaseLiquidityV2`,
    (a) => ({
      kind: 'remove',
      pool: a.pool as string,
      position: a.personalPosition as string,
      signer: a.owner as string,
      sides: pair(a, 'recipientAccount0', 'recipientAccount1', 'mint0', 'mint1'),
      bounds: [a.amount0Min as bigint, a.amount1Min as bigint],
    }),
  ],
]);
const readerOf = (leaf: SolanaLeaf) => READERS.get(`${leaf.program}/${leaf.name}`);

/**
 * Reads decoded leaves as one liquidity add or removal by `wallet`. Only a compute budget instruction may sit beside
 * it: a transfer, a swap or an account creation in the same transaction is another act and refuses it, as do a second
 * liquidity instruction, a signer that is not the wallet, and one token account named for both sides.
 */
export function liquidityIntent(leaves: readonly SolanaLeaf[], wallet: string): LiquidityIntentResult {
  const acts = leaves.filter((leaf) => readerOf(leaf) !== undefined);
  const other = leaves.find((leaf) => readerOf(leaf) === undefined && leaf.program !== computeBudgetProgram.address);
  if (other) return { ok: false, reason: 'other-instruction', index: other.index };
  const [act, second] = acts;
  if (act === undefined) return { ok: false, reason: 'no-liquidity', index: null };
  if (second !== undefined) return { ok: false, reason: 'several-liquidity', index: second.index };

  const { signer, ...read } = (readerOf(act) as Reader)(act.args as Args);
  if (signer !== wallet || read.sides[0].account === read.sides[1].account)
    return { ok: false, reason: 'other-signer', index: act.index };
  return { ok: true, intent: { ...read, program: act.program, wallet } };
}

export type LiquidityVerified =
  | Readonly<{ ok: true; moved: readonly [bigint, bigint]; slot: bigint }>
  | Readonly<{
      ok: false;
      reason: 'unreadable' | 'failed' | 'accounts-unknown' | 'not-the-wallets' | 'wrong-direction' | 'outside-bounds';
    }>;

/**
 * Simulates the exact bytes and holds the act to what the user confirmed. For an add, `confirmed` is the most each
 * side may leave the wallet; for a removal, the least each must reach it (at least one above zero). The instruction's
 * own bound also holds. A side that moves the other way, an account that is absent, not the wallet's or of another
 * mint than the instruction names, a failed or unreadable run, all refuse.
 */
export async function verifyLiquiditySimulation(
  port: SolanaSimulationPort,
  request: Readonly<{ wire: Uint8Array; liquidity: LiquidityIntent; confirmed: readonly [bigint, bigint] }>,
): Promise<LiquidityVerified> {
  const { liquidity, confirmed } = request;
  const adds = liquidity.kind === 'add';
  if (confirmed.some((c) => c < 0n) || (!adds && confirmed[0] === 0n && confirmed[1] === 0n))
    return { ok: false, reason: 'outside-bounds' };
  let sim: SolanaSimulation;
  try {
    sim = await port.simulate({ wire: request.wire, accounts: liquidity.sides.map((s) => s.account) });
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (typeof sim !== 'object' || sim === null || typeof sim.failed !== 'boolean')
    return { ok: false, reason: 'unreadable' };
  if (sim.failed) return { ok: false, reason: 'failed' };

  const moved: bigint[] = [];
  for (const [i, side] of liquidity.sides.entries()) {
    const a = sim.accounts[side.account];
    if (!a?.before || !a.after || a.before.mint !== side.mint || a.after.mint !== side.mint)
      return { ok: false, reason: 'accounts-unknown' };
    if (a.before.owner !== liquidity.wallet || a.after.owner !== liquidity.wallet)
      return { ok: false, reason: 'not-the-wallets' };
    // Positive: what reached the wallet for a removal, what left it for an add.
    const delta = adds ? a.before.amount - a.after.amount : a.after.amount - a.before.amount;
    if (delta < 0n) return { ok: false, reason: 'wrong-direction' };
    const own = liquidity.bounds[i] ?? null;
    const within = adds
      ? delta <= (confirmed[i] as bigint) && (own === null || delta <= own)
      : delta >= (confirmed[i] as bigint) && (own === null || delta >= own);
    if (!within) return { ok: false, reason: 'outside-bounds' };
    moved.push(delta);
  }
  if (moved[0] === 0n && moved[1] === 0n) return { ok: false, reason: 'wrong-direction' };
  return { ok: true, moved: [moved[0] as bigint, moved[1] as bigint], slot: sim.slot };
}
