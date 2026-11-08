import {
  type Address,
  type AddressesByLookupTableAddress,
  decompileTransactionMessage,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type Instruction,
  isSolanaError,
  SOLANA_ERROR__TRANSACTION__FAILED_TO_DECOMPILE_ADDRESS_LOOKUP_TABLE_CONTENTS_MISSING,
  SOLANA_ERROR__TRANSACTION__FAILED_TO_DECOMPILE_ADDRESS_LOOKUP_TABLE_INDEX_OUT_OF_RANGE,
} from '@solana/kit';

/** One instruction of a message with its accounts resolved, in the order the message lists them. */
export type SolanaInstruction = Readonly<{
  program: string;
  accounts: readonly string[];
  data: Uint8Array;
}>;

/** A transaction's message as it will be signed: who pays, the blockhash it lives by, and what it does. */
type SolanaMessage = Readonly<{
  feePayer: string;
  /** The blockhash the signature binds; the transaction is dead once the cluster is past its last valid height. */
  blockhash: string;
  instructions: readonly SolanaInstruction[];
}>;

type MessageRefusal = Readonly<{ reason: 'malformed' | 'lookup-table-missing'; message: string }>;

export type MessageResult =
  | Readonly<{ ok: true; message: SolanaMessage }>
  | Readonly<{ ok: false; refusal: MessageRefusal }>;

/**
 * Reads a serialized transaction (legacy or v0) into its message. A version-0 message names accounts through address
 * lookup tables: the caller passes the contents of every table it names, read at the slot the transaction will be sent,
 * and a table that is missing or an index past its end refuses the whole transaction. Bytes that do not decode, or that
 * leave trailing data, are refused: nothing is read in part.
 */
export function decodeSolanaMessage(
  transaction: Uint8Array,
  tables: AddressesByLookupTableAddress = {},
): MessageResult {
  try {
    const decoded = getTransactionDecoder().decode(transaction);
    if (getTransactionEncoder().encode(decoded).length !== transaction.length)
      return refuse('malformed', 'the transaction has trailing bytes');
    const { messageBytes } = decoded;
    const compiled = getCompiledTransactionMessageDecoder().decode(messageBytes);
    if (getCompiledTransactionMessageEncoder().encode(compiled).length !== messageBytes.length)
      return refuse('malformed', 'the message has trailing bytes');
    const decompiled = decompileTransactionMessage(compiled, { addressesByLookupTableAddress: tables });
    const { lifetimeConstraint } = decompiled as { lifetimeConstraint?: { blockhash?: string } };
    if (lifetimeConstraint?.blockhash === undefined) return refuse('malformed', 'the message has no blockhash');
    return {
      ok: true,
      message: {
        feePayer: decompiled.feePayer.address,
        blockhash: lifetimeConstraint.blockhash,
        instructions: (decompiled.instructions as readonly Instruction[]).map((instruction) => ({
          program: instruction.programAddress,
          accounts: (instruction.accounts ?? []).map((account: { address: Address }) => account.address),
          data: Uint8Array.from(instruction.data ?? []),
        })),
      },
    };
  } catch (error) {
    const missing =
      isSolanaError(error, SOLANA_ERROR__TRANSACTION__FAILED_TO_DECOMPILE_ADDRESS_LOOKUP_TABLE_CONTENTS_MISSING) ||
      isSolanaError(error, SOLANA_ERROR__TRANSACTION__FAILED_TO_DECOMPILE_ADDRESS_LOOKUP_TABLE_INDEX_OUT_OF_RANGE);
    return refuse(
      missing ? 'lookup-table-missing' : 'malformed',
      missing ? 'an address lookup table is missing or too short' : 'the transaction does not decode',
    );
  }
}

const refuse = (reason: MessageRefusal['reason'], message: string): MessageResult => ({
  ok: false,
  refusal: { reason, message },
});
