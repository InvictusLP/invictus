import { type BalanceChange, type Bounds, type BoundsRefusal, checkBounds } from './bounds.ts';

/** What a simulation of the exact transaction says, at the cluster's latest slot. */
export type SolanaSimulationResult = Readonly<{
  slot: bigint;
  /** The cluster's block height when it ran: the transaction is dead past its last valid height. */
  blockHeight: bigint;
  /** True when the simulated transaction failed. */
  failed: boolean;
  /** The net effect on the signing wallet's balances: the mint in base58 or `native` for SOL. */
  changes: readonly BalanceChange[];
  unitsConsumed: bigint;
}>;

/**
 * How a simulation is run: the caller supplies it (`simulateTransaction` of exactly these bytes, without a replaced
 * blockhash and without signature verification, through the chain transport).
 */
export type SolanaSimulationPort = Readonly<{
  simulate: (request: Readonly<{ transaction: Uint8Array; wallet: string }>) => Promise<SolanaSimulationResult>;
}>;

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const isResult = (value: unknown): value is SolanaSimulationResult => {
  if (typeof value !== 'object' || value === null) return false;
  const { slot, blockHeight, failed, changes, unitsConsumed } = value as Record<string, unknown>;
  return (
    typeof slot === 'bigint' &&
    typeof blockHeight === 'bigint' &&
    typeof failed === 'boolean' &&
    typeof unitsConsumed === 'bigint' &&
    Array.isArray(changes) &&
    changes.every(
      (change) =>
        typeof change === 'object' &&
        change !== null &&
        ((change as { asset?: unknown }).asset === 'native' ||
          (typeof (change as { asset?: unknown }).asset === 'string' &&
            MINT.test((change as { asset: string }).asset))) &&
        typeof (change as { delta?: unknown }).delta === 'bigint',
    )
  );
};

export type SolanaVerified =
  | Readonly<{ ok: true; result: SolanaSimulationResult }>
  | Readonly<{ ok: false; reason: 'failed' | 'unreadable' | 'expired' }>
  | Readonly<{ ok: false; reason: 'out-of-bounds'; refusal: BoundsRefusal; result: SolanaSimulationResult }>;

/**
 * Simulates the exact bytes that would be sent and holds the result to the bounds the user confirmed: a simulation that
 * fails, cannot be read (the port threw, or answered something that is not a result), ran past the transaction's last
 * valid block height, or whose balance changes leave the bounds is refused. A different outcome needs a new confirmation.
 */
export async function verifySolanaSimulation(
  port: SolanaSimulationPort,
  request: Readonly<{ transaction: Uint8Array; wallet: string; lastValidBlockHeight: bigint; bounds: Bounds }>,
): Promise<SolanaVerified> {
  let result: SolanaSimulationResult;
  try {
    result = await port.simulate({ transaction: request.transaction, wallet: request.wallet });
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (!isResult(result)) return { ok: false, reason: 'unreadable' };
  if (result.blockHeight > request.lastValidBlockHeight) return { ok: false, reason: 'expired' };
  if (result.failed) return { ok: false, reason: 'failed' };
  const refusal = checkBounds(request.bounds, result.changes);
  return refusal ? { ok: false, reason: 'out-of-bounds', refusal, result } : { ok: true, result };
}
