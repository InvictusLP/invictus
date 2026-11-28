import { getCompiledTransactionMessageDecoder, getTransactionDecoder } from '@solana/kit';

/** A Solana instruction that does one thing a registered program's entry names. */
export type SolanaLeaf = Readonly<{
  /** The program's address (base58). */
  program: string;
  /** The entry's name for the instruction, for example `transfer`. */
  name: string;
  /** What the entry's decoder made of the accounts and data. */
  args: unknown;
  /** The instruction's index in the message. */
  index: number;
}>;

export type SolanaRefusalReason =
  | 'malformed'
  | 'lookup-table'
  | 'too-many-instructions'
  | 'unknown-program'
  | 'unknown-instruction'
  | 'undecodable';

/** Why a transaction was refused and at which instruction (null for the message as a whole); no bytes are kept. */
export type SolanaRefusal = Readonly<{ reason: SolanaRefusalReason; index: number | null }>;

export type SolanaDecoded = { ok: true; leaves: readonly SolanaLeaf[] } | { ok: false; refusal: SolanaRefusal };

/** One instruction of a program: decoded from its account addresses and data, or the decoder throws. */
export type InstructionDecoder = (accounts: readonly string[], data: Uint8Array) => unknown;

/**
 * A program INVICTUS may call and the instructions it may call, by the lower case hex of the first `discriminator`
 * bytes of their data (1 for the token program, 4 for the system program, 8 for an Anchor program).
 */
export type ProgramEntry = Readonly<{
  address: string;
  name: string;
  discriminator: number;
  instructions: Readonly<Record<string, Readonly<{ name: string; decode: InstructionDecoder }>>>;
}>;

export type SolanaRegistry = Readonly<{ program: (address: string) => ProgramEntry | undefined }>;

/** A registry of the given programs. Two entries for one address are a mistake, not an override. */
export function createSolanaRegistry(entries: readonly ProgramEntry[]): SolanaRegistry {
  const byAddress = new Map<string, ProgramEntry>();
  for (const entry of entries) {
    if (byAddress.has(entry.address)) throw new Error(`program registered twice: ${entry.address}`);
    byAddress.set(entry.address, entry);
  }
  return { program: (address) => byAddress.get(address) };
}

/** A legacy or v0 transaction is at most 1,232 bytes; an instruction costs at least 3. */
export const MAX_SOLANA_INSTRUCTIONS = 64;

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

const refuse = (reason: SolanaRefusalReason, index: number | null = null): SolanaDecoded => ({
  ok: false,
  refusal: { reason, index },
});

/**
 * Reads a transaction's wire bytes down to its instructions, or refuses it whole. A program or instruction the
 * registry does not list, data that does not decode, and a message that reads accounts through an address lookup table
 * (which the bytes alone cannot resolve) are all refused.
 */
export function decodeSolanaTransaction(wire: Uint8Array, registry: SolanaRegistry): SolanaDecoded {
  let message: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>['decode']>;
  try {
    const tx = getTransactionDecoder().decode(wire);
    message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  } catch {
    return refuse('malformed');
  }
  // Only legacy and v0 messages are read; a v1 message lays its instructions out differently.
  if (message.version === 1) return refuse('malformed');
  if ('addressTableLookups' in message && (message.addressTableLookups?.length ?? 0) > 0) return refuse('lookup-table');
  if (message.instructions.length > MAX_SOLANA_INSTRUCTIONS) return refuse('too-many-instructions');

  const leaves: SolanaLeaf[] = [];
  for (const [index, instruction] of message.instructions.entries()) {
    const program = message.staticAccounts[instruction.programAddressIndex];
    const accounts = (instruction.accountIndices ?? []).map((i) => message.staticAccounts[i]);
    if (program === undefined || accounts.includes(undefined)) return refuse('malformed', index);
    const entry = registry.program(program);
    if (entry === undefined) return refuse('unknown-program', index);
    const data = new Uint8Array(instruction.data ?? []);
    const known = entry.instructions[toHex(data.subarray(0, entry.discriminator))];
    if (known === undefined) return refuse('unknown-instruction', index);
    try {
      leaves.push({ program, name: known.name, args: known.decode(accounts as string[], data), index });
    } catch {
      return refuse('undecodable', index);
    }
  }
  return { ok: true, leaves };
}
