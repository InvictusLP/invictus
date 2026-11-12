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

/** The system program: a transfer of SOL, its data `u32 2` then the lamports. Matched by the first byte `2`. */
export const systemProgram: ProgramEntry = {
  address: '11111111111111111111111111111111',
  name: 'system',
  instructions: { 2: { name: 'transfer', decode: systemTransfer } },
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
  instructions: { 12: { name: 'transferChecked', decode: transferChecked } },
};

/** The compute budget program's two instructions: a unit limit (u32) and a price in micro-lamports (u64). */
export const computeBudgetProgram: ProgramEntry = {
  address: 'ComputeBudget111111111111111111111111111111',
  name: 'compute-budget',
  instructions: {
    2: {
      name: 'setComputeUnitLimit',
      decode: (_a, data) => {
        exact(data, 5);
        return { units: view(data).getUint32(1, true) };
      },
    },
    3: {
      name: 'setComputeUnitPrice',
      decode: (_a, data) => {
        exact(data, 9);
        return { microLamports: view(data).getBigUint64(1, true) };
      },
    },
  },
};
