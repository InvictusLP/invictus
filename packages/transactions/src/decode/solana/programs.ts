import type { SolanaInstruction } from './message.ts';

// Program addresses: System, Token and Associated Token from `@solana-program/system` and `@solana-program/token`,
// Compute Budget from `@solana-program/compute-budget`, Token-2022 from the program id the Raydium CPMM decoder reads.
export const SYSTEM = '11111111111111111111111111111111';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ASSOCIATED_TOKEN = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';

/** What an instruction of an allowed program does, read from its bytes; the amounts are base units. */
export type SolanaLeaf =
  | Readonly<{ kind: 'sol-transfer'; from: string; to: string; lamports: bigint }>
  | Readonly<{
      kind: 'token-transfer';
      program: string;
      source: string;
      destination: string;
      authority: string;
      amount: bigint;
      /** The mint and decimals the instruction checks, when it is the checked variant. */
      mint?: string;
      decimals?: number;
    }>
  | Readonly<{ kind: 'token-close'; program: string; account: string; destination: string; owner: string }>
  | Readonly<{ kind: 'token-sync-native'; program: string; account: string }>
  | Readonly<{
      kind: 'ata-create';
      payer: string;
      account: string;
      owner: string;
      mint: string;
      /** True when an account that already exists is left as it is instead of failing. */
      idempotent: boolean;
    }>
  | Readonly<{ kind: 'compute-limit'; units: number }>
  | Readonly<{ kind: 'compute-price'; microLamports: bigint }>;

export type LeafResult = Readonly<{ ok: true; leaf: SolanaLeaf }> | Readonly<{ ok: false; reason: string }>;

const no = (reason: string): LeafResult => ({ ok: false, reason });
const yes = (leaf: SolanaLeaf): LeafResult => ({ ok: true, leaf });
const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

function system(i: SolanaInstruction): LeafResult {
  // Only `Transfer` (index 2): no account is created, assigned, allocated or handed to another program.
  if (i.data.length !== 12 || view(i.data).getUint32(0, true) !== 2 || i.accounts.length !== 2)
    return no('a System instruction other than a plain transfer');
  return yes({
    kind: 'sol-transfer',
    from: i.accounts[0] as string,
    to: i.accounts[1] as string,
    lamports: view(i.data).getBigUint64(4, true),
  });
}

function token(i: SolanaInstruction): LeafResult {
  const tag = i.data[0];
  const program = i.program;
  const at = (n: number) => i.accounts[n] as string;
  // Transfer: source, destination, authority (a multisig signer would add accounts, which this refuses).
  if (tag === 3 && i.data.length === 9 && i.accounts.length === 3)
    return yes({
      kind: 'token-transfer',
      program,
      source: at(0),
      destination: at(1),
      authority: at(2),
      amount: view(i.data).getBigUint64(1, true),
    });
  // TransferChecked: source, mint, destination, authority.
  if (tag === 12 && i.data.length === 10 && i.accounts.length === 4)
    return yes({
      kind: 'token-transfer',
      program,
      source: at(0),
      destination: at(2),
      authority: at(3),
      amount: view(i.data).getBigUint64(1, true),
      mint: at(1),
      decimals: i.data[9] as number,
    });
  // CloseAccount: account, destination of the lamports, owner.
  if (tag === 9 && i.data.length === 1 && i.accounts.length === 3)
    return yes({ kind: 'token-close', program, account: at(0), destination: at(1), owner: at(2) });
  if (tag === 17 && i.data.length === 1 && i.accounts.length === 1)
    return yes({ kind: 'token-sync-native', program, account: at(0) });
  // Approve, SetAuthority, Burn, MintTo, Freeze and every extension instruction are not an operation of INVICTUS.
  return no('a token instruction other than transfer, close and sync-native');
}

function associated(i: SolanaInstruction): LeafResult {
  const tag = i.data.length === 0 ? 0 : i.data[0];
  if ((tag !== 0 && tag !== 1) || i.data.length > 1 || i.accounts.length !== 6)
    return no('an associated token instruction other than create');
  const [payer, account, owner, mint] = i.accounts as [string, string, string, string];
  return yes({ kind: 'ata-create', payer, account, owner, mint, idempotent: tag === 1 });
}

function computeBudget(i: SolanaInstruction): LeafResult {
  const tag = i.data[0];
  if (tag === 2 && i.data.length === 5 && i.accounts.length === 0)
    return yes({ kind: 'compute-limit', units: view(i.data).getUint32(1, true) });
  if (tag === 3 && i.data.length === 9 && i.accounts.length === 0)
    return yes({ kind: 'compute-price', microLamports: view(i.data).getBigUint64(1, true) });
  return no('a compute budget instruction other than a unit limit or price');
}

const READERS = new Map<string, (i: SolanaInstruction) => LeafResult>([
  [SYSTEM, system],
  [TOKEN, token],
  [TOKEN_2022, token],
  [ASSOCIATED_TOKEN, associated],
  [COMPUTE_BUDGET, computeBudget],
]);

/** Reads one instruction of a program INVICTUS may call; any other program, or an instruction it does not list, is refused. */
export function readInstruction(instruction: SolanaInstruction): LeafResult {
  const read = READERS.get(instruction.program);
  return read === undefined ? no(`program ${instruction.program} is not one INVICTUS may call`) : read(instruction);
}
