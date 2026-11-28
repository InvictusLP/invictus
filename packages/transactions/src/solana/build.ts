import { AccountRole, address, getProgramDerivedAddress, type Instruction } from '@solana/kit';
import { raydiumCpmmProgram } from './programs.ts';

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
