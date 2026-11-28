import { createHash } from 'node:crypto';
import { decodeSolanaTransaction, type SolanaRefusal, type SolanaRegistry } from './decode.ts';
import { type SolanaIntentRefusalReason, type SwapIntent, swapIntent } from './intent.ts';
import {
  type LiquidityIntent,
  type LiquidityIntentRefusalReason,
  type LiquidityVerified,
  liquidityIntent,
  verifyLiquiditySimulation,
} from './liquidity.ts';
import { type SolanaSimulationPort, type SolanaVerified, verifySwapSimulation } from './verify.ts';

/**
 * The sha256 of a transaction's exact bytes, in hex. A review carries it, and what is signed must hash to it: a
 * transaction that differs in any byte from the reviewed one is not the reviewed one.
 */
export const wireDigest = (wire: Uint8Array): string => createHash('sha256').update(wire).digest('hex');

type Refused<Reason extends string> =
  | Readonly<{ ok: false; stage: 'decode'; refusal: SolanaRefusal }>
  | Readonly<{ ok: false; stage: 'intent'; reason: Reason }>
  | Readonly<{ ok: false; stage: 'simulation'; reason: string }>;

export type SolanaSwapReview =
  | Readonly<{ ok: true; swap: SwapIntent; spent: bigint; received: bigint; slot: bigint; digest: string }>
  | Refused<SolanaIntentRefusalReason>;

export type SolanaLiquidityReview =
  | Readonly<{
      ok: true;
      liquidity: LiquidityIntent;
      moved: readonly [bigint, bigint];
      slot: bigint;
      digest: string;
    }>
  | Refused<LiquidityIntentRefusalReason>;

/**
 * The whole review of a Solana swap transaction: read down to its instructions, read as the one swap the wallet makes,
 * then held to its simulation. The first stage that does not pass stops it, and the simulation never runs on a
 * transaction that was refused before it.
 */
export async function reviewSolanaSwap(
  port: SolanaSimulationPort,
  input: Readonly<{ wire: Uint8Array; registry: SolanaRegistry; wallet: string; minimumOut: bigint }>,
): Promise<SolanaSwapReview> {
  const decoded = decodeSolanaTransaction(input.wire, input.registry);
  if (!decoded.ok) return { ok: false, stage: 'decode', refusal: decoded.refusal };
  const intent = swapIntent(decoded.leaves, input.wallet);
  if (!intent.ok) return { ok: false, stage: 'intent', reason: intent.reason };
  const verified: SolanaVerified = await verifySwapSimulation(port, {
    wire: input.wire,
    swap: intent.swap,
    minimumOut: input.minimumOut,
  });
  if (!verified.ok) return { ok: false, stage: 'simulation', reason: verified.reason };
  return {
    ok: true,
    swap: intent.swap,
    spent: verified.spent,
    received: verified.received,
    slot: verified.slot,
    digest: wireDigest(input.wire),
  };
}

/** The same review for one liquidity add or removal; `confirmed` is what the user confirmed (see the verification). */
export async function reviewSolanaLiquidity(
  port: SolanaSimulationPort,
  input: Readonly<{
    wire: Uint8Array;
    registry: SolanaRegistry;
    wallet: string;
    confirmed: readonly [bigint, bigint];
  }>,
): Promise<SolanaLiquidityReview> {
  const decoded = decodeSolanaTransaction(input.wire, input.registry);
  if (!decoded.ok) return { ok: false, stage: 'decode', refusal: decoded.refusal };
  const intent = liquidityIntent(decoded.leaves, input.wallet);
  if (!intent.ok) return { ok: false, stage: 'intent', reason: intent.reason };
  const verified: LiquidityVerified = await verifyLiquiditySimulation(port, {
    wire: input.wire,
    liquidity: intent.intent,
    confirmed: input.confirmed,
  });
  if (!verified.ok) return { ok: false, stage: 'simulation', reason: verified.reason };
  return {
    ok: true,
    liquidity: intent.intent,
    moved: verified.moved,
    slot: verified.slot,
    digest: wireDigest(input.wire),
  };
}
