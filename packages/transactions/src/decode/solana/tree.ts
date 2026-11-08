import type { AddressesByLookupTableAddress } from '@solana/kit';
import { decodeSolanaMessage } from './message.ts';
import { readInstruction, type SolanaLeaf } from './programs.ts';

/** What the review binds: the wallet that signs and pays, and the accounts the confirmed intent may pay into. */
export type SolanaPolicy = Readonly<{
  wallet: string;
  /** Accounts a transfer may credit besides the wallet: the pool's vaults and the wallet's own token accounts. */
  recipients: ReadonlySet<string>;
  maxInstructions: number;
  maxComputeUnits: number;
  maxMicroLamportsPerUnit: bigint;
}>;

/** The Solana runtime caps one transaction at 1,400,000 compute units; a message may not ask for more. */
export const defaultSolanaPolicy = {
  maxInstructions: 16,
  maxComputeUnits: 1_400_000,
  maxMicroLamportsPerUnit: 1_000_000n,
} as const;

export type SolanaRefusalReason =
  | 'malformed'
  | 'lookup-table-missing'
  | 'wrong-fee-payer'
  | 'too-many-instructions'
  | 'unknown-instruction'
  | 'wrong-authority'
  | 'unknown-recipient'
  | 'budget-over-limit'
  | 'budget-repeated';

/** A transaction is refused whole; `index` names the instruction that stopped it, when one did. */
export type SolanaRefusal = Readonly<{ reason: SolanaRefusalReason; index?: number; message: string }>;

export type SolanaDecoded =
  | Readonly<{ ok: true; blockhash: string; leaves: readonly SolanaLeaf[] }>
  | Readonly<{ ok: false; refusal: SolanaRefusal }>;

const refuse = (reason: SolanaRefusalReason, message: string, index?: number): SolanaDecoded => ({
  ok: false,
  refusal: index === undefined ? { reason, message } : { reason, index, message },
});

/** The check of one leaf against the policy: a reason and message when it is refused. */
function check(leaf: SolanaLeaf, policy: SolanaPolicy): readonly [SolanaRefusalReason, string] | undefined {
  const { wallet, recipients } = policy;
  const credited = (account: string) => account === wallet || recipients.has(account);
  switch (leaf.kind) {
    case 'sol-transfer':
      if (leaf.from !== wallet) return ['wrong-authority', 'SOL leaves an account that is not the wallet'];
      return credited(leaf.to)
        ? undefined
        : ['unknown-recipient', `SOL goes to ${leaf.to}, which the intent does not name`];
    case 'token-transfer':
      if (leaf.authority !== wallet)
        return ['wrong-authority', 'a transfer is signed by an authority other than the wallet'];
      return credited(leaf.destination)
        ? undefined
        : ['unknown-recipient', `tokens go to ${leaf.destination}, which the intent does not name`];
    case 'token-close':
      return leaf.owner === wallet && leaf.destination === wallet
        ? undefined
        : ['wrong-authority', 'a token account is closed by or to someone other than the wallet'];
    case 'ata-create':
      return leaf.payer === wallet && leaf.owner === wallet
        ? undefined
        : ['wrong-authority', 'an associated account is created by or for someone other than the wallet'];
    case 'compute-limit':
      return leaf.units <= policy.maxComputeUnits
        ? undefined
        : ['budget-over-limit', 'the compute unit limit is too high'];
    case 'compute-price':
      return leaf.microLamports <= policy.maxMicroLamportsPerUnit
        ? undefined
        : ['budget-over-limit', 'the priority fee is above the cap'];
    case 'token-sync-native':
      return undefined;
  }
}

/**
 * Decodes a serialized Solana transaction down to what each instruction does, or refuses it whole: a fee payer other than
 * the wallet, an instruction of a program that is not listed or that the program's reader does not list, a transfer
 * signed by or paid to an account the intent does not name, a close to someone else, a compute budget above the cap or
 * set twice, and more instructions than the limit. `tables` holds the contents of the address lookup tables the message
 * names.
 */
export function decodeSolana(
  transaction: Uint8Array,
  policy: SolanaPolicy,
  tables: AddressesByLookupTableAddress = {},
): SolanaDecoded {
  const decoded = decodeSolanaMessage(transaction, tables);
  if (!decoded.ok) return refuse(decoded.refusal.reason, decoded.refusal.message);
  const { message } = decoded;
  if (message.feePayer !== policy.wallet) return refuse('wrong-fee-payer', 'the fee payer is not the wallet');
  if (message.instructions.length > policy.maxInstructions)
    return refuse('too-many-instructions', `more than ${policy.maxInstructions} instructions`);
  const leaves: SolanaLeaf[] = [];
  for (const [index, instruction] of message.instructions.entries()) {
    const read = readInstruction(instruction);
    if (!read.ok) return refuse('unknown-instruction', read.reason, index);
    const refused = check(read.leaf, policy);
    if (refused !== undefined) return refuse(refused[0], refused[1], index);
    if (
      (read.leaf.kind === 'compute-limit' || read.leaf.kind === 'compute-price') &&
      leaves.some((leaf) => leaf.kind === read.leaf.kind)
    )
      return refuse('budget-repeated', 'a compute budget instruction appears twice', index);
    leaves.push(read.leaf);
  }
  return { ok: true, blockhash: message.blockhash, leaves };
}
