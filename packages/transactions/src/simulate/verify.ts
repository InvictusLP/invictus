import type { Call, Hex } from '../decode/call.ts';
import { type BalanceChange, type Bounds, type BoundsRefusal, checkBounds } from './bounds.ts';

/** What a simulation of the exact calls says, at the latest block. */
export type SimulationResult = Readonly<{
  block: bigint;
  /** True when the transaction, or any call in it, reverted. */
  reverted: boolean;
  /** The net effect on the signing wallet's balances. */
  changes: readonly BalanceChange[];
  gasUsed: bigint;
}>;

/** How a simulation is run: the caller supplies it (an `eth_simulateV1` request through the chain transport). */
export type SimulationPort = Readonly<{
  simulate: (request: Readonly<{ chain: string; from: Hex; calls: readonly Call[] }>) => Promise<SimulationResult>;
}>;

export type Verified =
  | Readonly<{ ok: true; result: SimulationResult }>
  | Readonly<{ ok: false; reason: 'reverted' | 'unreadable' }>
  | Readonly<{ ok: false; reason: 'out-of-bounds'; refusal: BoundsRefusal; result: SimulationResult }>;

/**
 * Simulates the exact calls that would be sent and holds the result to the bounds the user confirmed. A simulation that
 * reverts, that cannot be read (the port threw, or answered nothing), or whose balance changes leave the bounds is
 * refused: the confirmation bound the amounts of the review, and a different outcome needs a new confirmation.
 */
export async function verifySimulation(
  port: SimulationPort,
  request: Readonly<{ chain: string; from: Hex; calls: readonly Call[]; bounds: Bounds }>,
): Promise<Verified> {
  let result: SimulationResult;
  try {
    result = await port.simulate({ chain: request.chain, from: request.from, calls: request.calls });
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (result.reverted) return { ok: false, reason: 'reverted' };
  const refusal = checkBounds(request.bounds, result.changes);
  return refusal ? { ok: false, reason: 'out-of-bounds', refusal, result } : { ok: true, result };
}
