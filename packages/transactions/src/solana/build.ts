import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressEncoder,
  getProgramDerivedAddress,
  getTransactionEncoder,
  type Instruction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { associatedTokenProgram, raydiumCpmmProgram, systemProgram, tokenProgram } from './programs.ts';

/** One side of a swap: the wallet's token account, the pool's vault for the token, its mint and its token program. */
type Side = Readonly<{ account: string; vault: string; mint: string; program: string }>;

const AUTHORITY_SEED = new TextEncoder().encode('vault_and_lp_mint_auth_seed');

/**
 * The Raydium CPMM `swap_base_input` instruction: the wallet pays `amountIn` of the input side for at least
 * `minimumAmountOut` of the output side. The pool authority is the program's PDA. Accounts, their roles and the data
 * follow the IDL of `raydium-io/raydium-idl` (`raydium_cpmm/raydium_cp_swap.json`, sha256
 * `1202f6dc8e1c3216598f2ad5c620b9aa8c64ac584563fafed68125c27fb6df81`); what comes out is read back by the review, so a
 * wrong layout is refused there, never signed.
 */
export async function buildCpmmSwapBaseInput(
  input: Readonly<{
    wallet: string;
    pool: string;
    ammConfig: string;
    observation: string;
    input: Side;
    output: Side;
    amountIn: bigint;
    minimumAmountOut: bigint;
  }>,
): Promise<Instruction> {
  const { amountIn, minimumAmountOut } = input;
  const U64_MAX = (1n << 64n) - 1n;
  if (amountIn <= 0n || amountIn > U64_MAX || minimumAmountOut < 0n || minimumAmountOut > U64_MAX)
    throw new RangeError('amount out of range');
  const [authority] = await getProgramDerivedAddress({
    programAddress: address(raydiumCpmmProgram.address),
    seeds: [AUTHORITY_SEED],
  });
  const meta = (key: string, role: AccountRole) => ({ address: address(key), role });
  const data = new Uint8Array(24);
  data.set([0x8f, 0xbe, 0x5a, 0xda, 0xc4, 0x1e, 0x33, 0xde]);
  const view = new DataView(data.buffer);
  view.setBigUint64(8, amountIn, true);
  view.setBigUint64(16, minimumAmountOut, true);
  return {
    programAddress: address(raydiumCpmmProgram.address),
    accounts: [
      meta(input.wallet, AccountRole.READONLY_SIGNER),
      meta(authority, AccountRole.READONLY),
      meta(input.ammConfig, AccountRole.READONLY),
      meta(input.pool, AccountRole.WRITABLE),
      meta(input.input.account, AccountRole.WRITABLE),
      meta(input.output.account, AccountRole.WRITABLE),
      meta(input.input.vault, AccountRole.WRITABLE),
      meta(input.output.vault, AccountRole.WRITABLE),
      meta(input.input.program, AccountRole.READONLY),
      meta(input.output.program, AccountRole.READONLY),
      meta(input.input.mint, AccountRole.READONLY),
      meta(input.output.mint, AccountRole.READONLY),
      meta(input.observation, AccountRole.WRITABLE),
    ],
    data,
  };
}

/** The wallet's associated token account for a mint: the program's PDA of the owner, the token program and the mint. */
export async function associatedTokenAddress(owner: string, mint: string, program: string): Promise<string> {
  const encode = (key: string) => getAddressEncoder().encode(address(key));
  const [found] = await getProgramDerivedAddress({
    programAddress: address(associatedTokenProgram.address),
    seeds: [encode(owner), encode(program), encode(mint)],
  });
  return found;
}

const createAccount = (wallet: string, account: string, mint: string): Instruction => ({
  programAddress: address(associatedTokenProgram.address),
  accounts: [
    { address: address(wallet), role: AccountRole.WRITABLE_SIGNER },
    { address: address(account), role: AccountRole.WRITABLE },
    { address: address(wallet), role: AccountRole.READONLY },
    { address: address(mint), role: AccountRole.READONLY },
    { address: address(systemProgram.address), role: AccountRole.READONLY },
    { address: address(tokenProgram.address), role: AccountRole.READONLY },
  ],
  data: new Uint8Array([1]),
});

const fund = (wallet: string, account: string, lamports: bigint): Instruction => {
  const data = new Uint8Array(12);
  data[0] = 2;
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  return {
    programAddress: address(systemProgram.address),
    accounts: [
      { address: address(wallet), role: AccountRole.WRITABLE_SIGNER },
      { address: address(account), role: AccountRole.WRITABLE },
    ],
    data,
  };
};

const sync = (account: string): Instruction => ({
  programAddress: address(tokenProgram.address),
  accounts: [{ address: address(account), role: AccountRole.WRITABLE }],
  data: new Uint8Array([17]),
});

/** Wrapped SOL, the mint of the native token. */
export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';

/**
 * An unsigned transaction of one CPMM exact-in swap by `wallet`, as wire bytes with empty signatures. The wallet's
 * associated token accounts are derived, not taken. The output account is created if asked; an input of wrapped SOL
 * is created, funded with exactly `amountIn` of the wallet's SOL and synced. The blockhash is the caller's, taken at
 * confirmation.
 */
export async function composeCpmmSwap(
  input: Readonly<{
    wallet: string;
    pool: string;
    ammConfig: string;
    observation: string;
    input: Omit<Side, 'account'>;
    output: Omit<Side, 'account'>;
    amountIn: bigint;
    minimumAmountOut: bigint;
    createOutputAccount: boolean;
    blockhash: string;
    lastValidBlockHeight: bigint;
  }>,
): Promise<Uint8Array> {
  const inAccount = await associatedTokenAddress(input.wallet, input.input.mint, input.input.program);
  const outAccount = await associatedTokenAddress(input.wallet, input.output.mint, input.output.program);
  const wraps = input.input.mint === WRAPPED_SOL;
  const swap = await buildCpmmSwapBaseInput({
    ...input,
    input: { ...input.input, account: inAccount },
    output: { ...input.output, account: outAccount },
  });
  const instructions = [
    ...(wraps
      ? [
          createAccount(input.wallet, inAccount, WRAPPED_SOL),
          fund(input.wallet, inAccount, input.amountIn),
          sync(inAccount),
        ]
      : []),
    ...(input.createOutputAccount ? [createAccount(input.wallet, outAccount, input.output.mint)] : []),
    swap,
  ];
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(input.wallet), m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: input.blockhash as never, lastValidBlockHeight: input.lastValidBlockHeight },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  return new Uint8Array(getTransactionEncoder().encode(compileTransaction(message)));
}
