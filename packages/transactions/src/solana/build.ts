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
import {
  associatedTokenProgram,
  computeBudgetProgram,
  meteoraDammProgram,
  raydiumCpmmProgram,
  systemProgram,
  tokenProgram,
} from './programs.ts';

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

const DAMM_EVENT_AUTHORITY_SEED = new TextEncoder().encode('__event_authority');

/**
 * The Meteora DAMM v2 `swap` instruction (exact in, minimum out) by the wallet, with no referral account (the
 * program's own address stands for none). The pool authority is the fixed address the IDL names and the event authority
 * is the program's PDA; accounts, roles and the discriminator follow the IDL bundled in `@meteora-ag/cp-amm-sdk` 1.5.1
 * (program version 0.2.5; tarball sha256 `f1762590d9883a7e569c56653eafb9dbe2bcd641f988826396d6b045da5abeb6`).
 */
export async function buildDammSwap(
  input: Readonly<{
    wallet: string;
    pool: string;
    tokenA: Omit<Side, 'account'>;
    tokenB: Omit<Side, 'account'>;
    inputAccount: string;
    outputAccount: string;
    amountIn: bigint;
    minimumAmountOut: bigint;
  }>,
): Promise<Instruction> {
  const { amountIn, minimumAmountOut } = input;
  const U64_MAX = (1n << 64n) - 1n;
  if (amountIn <= 0n || amountIn > U64_MAX || minimumAmountOut < 0n || minimumAmountOut > U64_MAX)
    throw new RangeError('amount out of range');
  const program = meteoraDammProgram.address;
  const [eventAuthority] = await getProgramDerivedAddress({
    programAddress: address(program),
    seeds: [DAMM_EVENT_AUTHORITY_SEED],
  });
  const meta = (key: string, role: AccountRole) => ({ address: address(key), role });
  const data = new Uint8Array(24);
  data.set([0xf8, 0xc6, 0x9e, 0x91, 0xe1, 0x75, 0x87, 0xc8]);
  const view = new DataView(data.buffer);
  view.setBigUint64(8, amountIn, true);
  view.setBigUint64(16, minimumAmountOut, true);
  return {
    programAddress: address(program),
    accounts: [
      meta(DAMM_POOL_AUTHORITY, AccountRole.READONLY),
      meta(input.pool, AccountRole.WRITABLE),
      meta(input.inputAccount, AccountRole.WRITABLE),
      meta(input.outputAccount, AccountRole.WRITABLE),
      meta(input.tokenA.vault, AccountRole.WRITABLE),
      meta(input.tokenB.vault, AccountRole.WRITABLE),
      meta(input.tokenA.mint, AccountRole.READONLY),
      meta(input.tokenB.mint, AccountRole.READONLY),
      meta(input.wallet, AccountRole.READONLY_SIGNER),
      meta(input.tokenA.program, AccountRole.READONLY),
      meta(input.tokenB.program, AccountRole.READONLY),
      meta(program, AccountRole.READONLY),
      meta(eventAuthority, AccountRole.READONLY),
      meta(program, AccountRole.READONLY),
    ],
    data,
  };
}

/** The pool authority of every DAMM v2 pool, a fixed address in the IDL. */
const DAMM_POOL_AUTHORITY = 'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC';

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

/** The compute budget program's two instructions: the unit limit (u32, index 2) and the price in micro-lamports (u64, 3). */
const budget = (priority: Priority): Instruction[] => {
  const limit = new Uint8Array(5);
  limit[0] = 2;
  new DataView(limit.buffer).setUint32(1, priority.unitLimit, true);
  const price = new Uint8Array(9);
  price[0] = 3;
  new DataView(price.buffer).setBigUint64(1, priority.microLamports, true);
  const programAddress = address(computeBudgetProgram.address);
  return [
    { programAddress, data: limit },
    { programAddress, data: price },
  ];
};

const sync = (account: string): Instruction => ({
  programAddress: address(tokenProgram.address),
  accounts: [{ address: address(account), role: AccountRole.WRITABLE }],
  data: new Uint8Array([17]),
});

/** What the wallet pays to be included sooner: a unit limit (from the simulation) and a price in micro-lamports. */
export type Priority = Readonly<{ unitLimit: number; microLamports: bigint }>;

/** Wrapped SOL, the mint of the native token. */
export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';

/**
 * An unsigned transaction of one exact-in swap by `wallet`, as wire bytes with empty signatures. The wallet's
 * associated token accounts are derived, not taken. The output account is created if asked; an input of wrapped SOL
 * is created, funded with exactly `amountIn` of the wallet's SOL and synced. The blockhash is the caller's, taken at
 * confirmation. `swap` builds the protocol's instruction from the two derived accounts.
 */
async function composeSwap(
  input: Readonly<{
    wallet: string;
    input: Readonly<{ mint: string; program: string }>;
    output: Readonly<{ mint: string; program: string }>;
    amountIn: bigint;
    createOutputAccount: boolean;
    blockhash: string;
    lastValidBlockHeight: bigint;
    priority?: Priority;
    swap: (accounts: Readonly<{ input: string; output: string }>) => Promise<Instruction>;
  }>,
): Promise<Uint8Array> {
  const inAccount = await associatedTokenAddress(input.wallet, input.input.mint, input.input.program);
  const outAccount = await associatedTokenAddress(input.wallet, input.output.mint, input.output.program);
  const wraps = input.input.mint === WRAPPED_SOL;
  const swap = await input.swap({ input: inAccount, output: outAccount });
  if (input.priority !== undefined) {
    const { unitLimit, microLamports } = input.priority;
    if (
      !Number.isInteger(unitLimit) ||
      unitLimit < 1 ||
      unitLimit > 0xffff_ffff ||
      microLamports < 0n ||
      microLamports > (1n << 64n) - 1n
    )
      throw new RangeError('priority out of range');
  }
  const instructions = [
    ...(input.priority ? budget(input.priority) : []),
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

type Common = Readonly<{
  wallet: string;
  priority?: Priority;
  amountIn: bigint;
  minimumAmountOut: bigint;
  createOutputAccount: boolean;
  blockhash: string;
  lastValidBlockHeight: bigint;
}>;

/** A Raydium CPMM exact-in swap, composed (see `composeSwap`). */
export function composeCpmmSwap(
  input: Common &
    Readonly<{
      pool: string;
      ammConfig: string;
      observation: string;
      input: Omit<Side, 'account'>;
      output: Omit<Side, 'account'>;
    }>,
): Promise<Uint8Array> {
  return composeSwap({
    ...input,
    swap: (accounts) =>
      buildCpmmSwapBaseInput({
        ...input,
        input: { ...input.input, account: accounts.input },
        output: { ...input.output, account: accounts.output },
      }),
  });
}

/** A Meteora DAMM v2 exact-in swap, composed (see `composeSwap`). */
export function composeDammSwap(
  input: Common &
    Readonly<{
      pool: string;
      tokenA: Omit<Side, 'account'>;
      tokenB: Omit<Side, 'account'>;
      /** Which of the pool's two tokens the wallet pays in. */
      pays: 'a' | 'b';
    }>,
): Promise<Uint8Array> {
  const [from, to] = input.pays === 'a' ? [input.tokenA, input.tokenB] : [input.tokenB, input.tokenA];
  return composeSwap({
    ...input,
    input: from,
    output: to,
    swap: (accounts) => buildDammSwap({ ...input, inputAccount: accounts.input, outputAccount: accounts.output }),
  });
}
