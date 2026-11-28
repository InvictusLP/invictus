import { decodeSolanaTransaction, type SolanaRefusal, type SolanaRegistry } from './decode.ts';
import { type SolanaIntentRefusalReason, type SwapIntent, swapIntent } from './intent.ts';
import { type SolanaSimulationPort, type SolanaVerified, verifySwapSimulation } from './verify.ts';

export type SolanaSwapReview =
  | Readonly<{ ok: true; swap: SwapIntent; spent: bigint; received: bigint; slot: bigint }>
  | Readonly<{ ok: false; stage: 'decode'; refusal: SolanaRefusal }>
  | Readonly<{ ok: false; stage: 'intent'; reason: SolanaIntentRefusalReason }>
  | Readonly<{ ok: false; stage: 'simulation'; reason: Extract<SolanaVerified, { ok: false }>['reason'] }>;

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
  const verified = await verifySwapSimulation(port, {
    wire: input.wire,
    swap: intent.swap,
    minimumOut: input.minimumOut,
  });
  if (!verified.ok) return { ok: false, stage: 'simulation', reason: verified.reason };
  return { ok: true, swap: intent.swap, spent: verified.spent, received: verified.received, slot: verified.slot };
}
