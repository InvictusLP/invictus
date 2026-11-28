import { meteora, raydium } from '@invictus/protocols';
import type { InstructionDecoder, ProgramEntry } from './decode.ts';

const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

/** The instruction data is exactly `length` bytes, or the instruction is not what its leading byte says. */
function exact(data: Uint8Array, length: number): void {
  if (data.length !== length) throw new RangeError('wrong length');
}

const systemTransfer: InstructionDecoder = (accounts, data) => {
  // The system program's instruction index is a u32; `Transfer` is 2 followed by a u64 of lamports.
  exact(data, 12);
  const v = view(data);
  if (v.getUint32(0, true) !== 2) throw new RangeError('not a transfer');
  if (accounts.length !== 2) throw new RangeError('wrong accounts');
  return { from: accounts[0], to: accounts[1], lamports: v.getBigUint64(4, true) };
};

/** The system program: a transfer of SOL, its data `u32 2` then the lamports.  */
export const systemProgram: ProgramEntry = {
  address: '11111111111111111111111111111111',
  name: 'system',
  discriminator: 4,
  instructions: { '02000000': { name: 'transfer', decode: systemTransfer } },
};

const transferChecked: InstructionDecoder = (accounts, data) => {
  // `TransferChecked` is 12, a u64 amount and the mint's decimals; accounts: source, mint, destination, authority.
  exact(data, 10);
  if (accounts.length !== 4) throw new RangeError('wrong accounts (multisig is not supported)');
  return {
    source: accounts[0],
    mint: accounts[1],
    destination: accounts[2],
    authority: accounts[3],
    amount: view(data).getBigUint64(1, true),
    decimals: data[9],
  };
};

/** The classic SPL Token program: a checked transfer, which names the mint and its decimals. */
export const tokenProgram: ProgramEntry = {
  address: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  name: 'token',
  discriminator: 1,
  instructions: { '0c': { name: 'transferChecked', decode: transferChecked } },
};

/** The compute budget program's two instructions: a unit limit (u32) and a price in micro-lamports (u64). */
export const computeBudgetProgram: ProgramEntry = {
  address: 'ComputeBudget111111111111111111111111111111',
  name: 'compute-budget',
  discriminator: 1,
  instructions: {
    '02': {
      name: 'setComputeUnitLimit',
      decode: (_a, data) => {
        exact(data, 5);
        return { units: view(data).getUint32(1, true) };
      },
    },
    '03': {
      name: 'setComputeUnitPrice',
      decode: (_a, data) => {
        exact(data, 9);
        return { microLamports: view(data).getBigUint64(1, true) };
      },
    },
  },
};

const cpmmAddress = raydium.raydiumPrograms.find((p) => p.variant === 'cpmm')?.address;
if (cpmmAddress === undefined) throw new Error('the Raydium CPMM program is not registered');

const cpmmSwapBaseInput: InstructionDecoder = (accounts, data) => {
  // `swap_base_input`: the Anchor discriminator, amount_in (u64) and minimum_amount_out (u64); 13 accounts.
  exact(data, 24);
  if (accounts.length !== 13) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    payer: accounts[0],
    pool: accounts[3],
    inputAccount: accounts[4],
    outputAccount: accounts[5],
    inputMint: accounts[10],
    outputMint: accounts[11],
    amountIn: v.getBigUint64(8, true),
    minimumAmountOut: v.getBigUint64(16, true),
  };
};

/**
 * Raydium CPMM: an exact-in swap. The discriminator and the account order were read from a mainnet instruction
 * (a swap of the protocol's own fixture, the payer a signer, the pool, mints and amounts equal to the fixture's).
 * `swap_base_output` is not listed: its layout has not been read from a real instruction.
 */
export const raydiumCpmmProgram: ProgramEntry = {
  address: cpmmAddress,
  name: 'raydium-cpmm',
  discriminator: 8,
  instructions: { '8fbe5adac41e33de': { name: 'swapBaseInput', decode: cpmmSwapBaseInput } },
};

const dlmmSwap2: InstructionDecoder = (accounts, data) => {
  // `swap2`: the discriminator, amount_in (u64), min_amount_out (u64) and an empty remaining-accounts-info (u32 0);
  // 16 named accounts, then the bin arrays the swap crosses (at least one). Slices for transfer hooks are refused.
  exact(data, 28);
  if (view(data).getUint32(24, true) !== 0) throw new RangeError('remaining accounts info');
  if (accounts.length < 17) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    pool: accounts[0],
    userInAccount: accounts[4],
    userOutAccount: accounts[5],
    mintX: accounts[6],
    mintY: accounts[7],
    user: accounts[10],
    amountIn: v.getBigUint64(8, true),
    minimumAmountOut: v.getBigUint64(16, true),
  };
};

/** Meteora DLMM: an exact-in `swap2`, its layout read from a mainnet instruction of the protocol's fixture. */
export const meteoraDlmmProgram: ProgramEntry = {
  address: meteora.dlmmProgram.address,
  name: 'meteora-dlmm',
  discriminator: 8,
  instructions: { '414b3f4ceb5b5b88': { name: 'swap2', decode: dlmmSwap2 } },
};

const dammSwap: InstructionDecoder = (accounts, data) => {
  // `swap`: the discriminator, amount_in (u64) and minimum_amount_out (u64); 14 accounts, the referral one optional
  // (the program's own address stands for none).
  exact(data, 24);
  if (accounts.length !== 14) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    pool: accounts[1],
    inputAccount: accounts[2],
    outputAccount: accounts[3],
    mintA: accounts[6],
    mintB: accounts[7],
    payer: accounts[8],
    referralAccount: accounts[11] === meteora.dammV2Program.address ? null : accounts[11],
    amountIn: v.getBigUint64(8, true),
    minimumAmountOut: v.getBigUint64(16, true),
  };
};

/** Meteora DAMM v2: an exact-in `swap`, its layout read from a mainnet instruction of the protocol's fixture. */
export const meteoraDammProgram: ProgramEntry = {
  address: meteora.dammV2Program.address,
  name: 'meteora-damm-v2',
  discriminator: 8,
  instructions: { f8c69e91e17587c8: { name: 'swap', decode: dammSwap } },
};
