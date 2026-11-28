import { getAddressDecoder } from '@solana/kit';
import type { SolanaSimulation, SolanaSimulationPort, TokenAccountState } from './verify.ts';

/** An account as the chain returns it (what `@invictus/chains` reads and simulates). */
export type RawAccount = Readonly<{ owner: string; data: Uint8Array }>;

/** The two reads a simulation of a swap needs; the caller wires them to the chains transport. */
export type SimulationReads = Readonly<{
  /** The accounts now, in the order asked, with the slot they were read at. */
  before: (keys: readonly string[]) => Promise<Readonly<{ slot: number; accounts: readonly (RawAccount | null)[] }>>;
  /** The accounts after the transaction, read no earlier than `minSlot`. */
  after: (
    wire: Uint8Array,
    keys: readonly string[],
    minSlot: number,
  ) => Promise<Readonly<{ slot: number; failed: boolean; accounts: readonly (RawAccount | null)[] }>>;
}>;

const TOKEN_PROGRAMS = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]);
/** A token account is 165 bytes (a Token-2022 one may carry extensions after them): mint, owner, then the amount. */
const TOKEN_ACCOUNT_BYTES = 165;

/** The mint, owner and balance of a token account; `null` for an absent account or one that is not a token account. */
export function tokenAccountOf(account: RawAccount | null): TokenAccountState | null {
  if (account === null || !TOKEN_PROGRAMS.has(account.owner) || account.data.length < TOKEN_ACCOUNT_BYTES) return null;
  const decoder = getAddressDecoder();
  const { data } = account;
  return {
    mint: decoder.decode(data.subarray(0, 32)),
    owner: decoder.decode(data.subarray(32, 64)),
    amount: new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true),
  };
}

/**
 * A simulation port over two reads: the accounts now, then the accounts after the run at a slot no earlier than the
 * first read. A block landing between them changes the figures, so the check on exact amounts refuses rather than
 * passes a skewed pair.
 */
export function createSolanaSimulationPort(reads: SimulationReads): SolanaSimulationPort {
  return {
    async simulate({ wire, accounts }): Promise<SolanaSimulation> {
      const before = await reads.before(accounts);
      const after = await reads.after(wire, accounts, before.slot);
      if (before.accounts.length !== accounts.length || (!after.failed && after.accounts.length !== accounts.length))
        throw new RangeError('answers another number of accounts');
      return {
        slot: BigInt(after.slot),
        failed: after.failed,
        accounts: Object.fromEntries(
          accounts.map((key, i) => [
            key,
            { before: tokenAccountOf(before.accounts[i] ?? null), after: tokenAccountOf(after.accounts[i] ?? null) },
          ]),
        ),
      };
    },
  };
}
