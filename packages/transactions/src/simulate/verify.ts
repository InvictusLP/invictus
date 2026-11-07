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

/** An asset is the native coin or a token by its address in lower case, as the bounds name it. */
const isAsset = (value: unknown): boolean =>
  value === 'native' || (typeof value === 'string' && /^0x[0-9a-f]{40}$/.test(value));

const isResult = (value: unknown): value is SimulationResult => {
  if (typeof value !== 'object' || value === null) return false;
  const { reverted, changes, block, gasUsed } = value as Record<string, unknown>;
  return (
    typeof reverted === 'boolean' &&
    typeof block === 'bigint' &&
    typeof gasUsed === 'bigint' &&
    Array.isArray(changes) &&
    changes.every(
      (change) =>
        typeof change === 'object' &&
        change !== null &&
        isAsset((change as { asset?: unknown }).asset) &&
        typeof (change as { delta?: unknown }).delta === 'bigint',
    )
  );
};

export type Verified =
  | Readonly<{ ok: true; result: SimulationResult }>
  | Readonly<{ ok: false; reason: 'reverted' | 'unreadable' }>
  | Readonly<{ ok: false; reason: 'out-of-bounds'; refusal: BoundsRefusal; result: SimulationResult }>;

/**
 * Simulates the exact calls that would be sent and holds the result to the bounds the user confirmed. A simulation that
 * reverts, that cannot be read (the port threw, or answered nothing), or whose balance changes leave the bounds is
 * refused, as is an answer that is not a well-formed result: the confirmation bound the amounts of the review, and a different outcome needs a new confirmation.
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
  // The port's type is checked at compile time only: an answer that is not a result is unreadable, and never read on.
  if (!isResult(result)) return { ok: false, reason: 'unreadable' };
  if (result.reverted) return { ok: false, reason: 'reverted' };
  const refusal = checkBounds(request.bounds, result.changes);
  return refusal ? { ok: false, reason: 'out-of-bounds', refusal, result } : { ok: true, result };
}
