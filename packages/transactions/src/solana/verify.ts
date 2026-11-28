import type { SwapIntent } from './intent.ts';

/** A token account as a simulation read it: its mint, owner and balance in base units. */
export type TokenAccountState = Readonly<{ mint: string; owner: string; amount: bigint }>;

/** What a simulation of the exact transaction bytes says: each named account before and after (null: absent). */
export type SolanaSimulation = Readonly<{
  slot: bigint;
  /** True when the transaction failed in the simulation. */
  failed: boolean;
  accounts: Readonly<
    Record<string, Readonly<{ before: TokenAccountState | null; after: TokenAccountState | null }> | undefined>
  >;
}>;

/** How a simulation is run: the caller supplies it (`simulateTransaction` with the accounts to return, replacing the blockhash). */
export type SolanaSimulationPort = Readonly<{
  simulate: (request: Readonly<{ wire: Uint8Array; accounts: readonly string[] }>) => Promise<SolanaSimulation>;
}>;

export type SolanaVerified =
  | Readonly<{ ok: true; spent: bigint; received: bigint; slot: bigint }>
  | Readonly<{
      ok: false;
      reason:
        | 'unreadable'
        | 'failed'
        | 'accounts-unknown'
        | 'not-the-wallets'
        | 'same-mint'
        | 'wrong-amount-in'
        | 'below-minimum-out';
    }>;

/**
 * Simulates the exact bytes and holds the swap to what the user confirmed. `minimumOut` is the confirmed least out,
 * above zero: the instruction's own minimum may be lower, never the bound. The simulation must fail closed on anything
 * unproven: a failed run, an unreadable answer, a token account that is absent or not the wallet's, two accounts of one
 * mint, more or less spent than the instruction's exact amount, or less received than the bound.
 */
export async function verifySwapSimulation(
  port: SolanaSimulationPort,
  request: Readonly<{ wire: Uint8Array; swap: SwapIntent; minimumOut: bigint }>,
): Promise<SolanaVerified> {
  const { swap, minimumOut } = request;
  if (minimumOut <= 0n) return { ok: false, reason: 'below-minimum-out' };
  let sim: SolanaSimulation;
  try {
    sim = await port.simulate({ wire: request.wire, accounts: [swap.inputAccount, swap.outputAccount] });
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (typeof sim !== 'object' || sim === null || typeof sim.failed !== 'boolean')
    return { ok: false, reason: 'unreadable' };
  if (sim.failed) return { ok: false, reason: 'failed' };

  // A token account the transaction creates does not exist before it: it starts empty, as its creation says.
  const start = (account: string) => {
    const a = sim.accounts[account];
    const mint = swap.created[account];
    if (a?.before === null && mint !== undefined && a.after?.mint === mint)
      return { before: { mint, owner: a.after.owner, amount: 0n }, after: a.after };
    return a;
  };
  const input = start(swap.inputAccount);
  const output = start(swap.outputAccount);
  if (!input?.before || !input.after || !output?.before || !output.after)
    return { ok: false, reason: 'accounts-unknown' };
  const states = [input.before, input.after, output.before, output.after];
  if (states.some((s) => s.owner !== swap.wallet)) return { ok: false, reason: 'not-the-wallets' };
  if (input.before.mint !== input.after.mint || output.before.mint !== output.after.mint)
    return { ok: false, reason: 'accounts-unknown' };
  if (input.before.mint === output.before.mint) return { ok: false, reason: 'same-mint' };

  // Wrapped SOL funded in the transaction is part of what the input account holds before the swap.
  const spent = input.before.amount + swap.funded - input.after.amount;
  const received = output.after.amount - output.before.amount;
  if (spent !== swap.amountIn) return { ok: false, reason: 'wrong-amount-in' };
  if (received < minimumOut || received < swap.minimumAmountOut) return { ok: false, reason: 'below-minimum-out' };
  return { ok: true, spent, received, slot: sim.slot };
}
