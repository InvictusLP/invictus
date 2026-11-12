import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getTransactionEncoder,
  type Instruction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { describe, expect, it } from 'vitest';
import { createSolanaRegistry, decodeSolanaTransaction } from './decode.ts';
import { computeBudgetProgram, systemProgram, tokenProgram } from './programs.ts';

const registry = createSolanaRegistry([systemProgram, tokenProgram, computeBudgetProgram]);
const A = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T');
const B = address('8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR');
const MINT = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

function wire(instructions: Instruction[]): Uint8Array {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(A, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T' as never, lastValidBlockHeight: 1n },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  return new Uint8Array(getTransactionEncoder().encode(compileTransaction(message)));
}

const transfer = (lamports: bigint): Instruction => ({
  programAddress: systemProgram.address as never,
  accounts: [
    { address: A, role: AccountRole.WRITABLE_SIGNER },
    { address: B, role: AccountRole.WRITABLE },
  ],
  data: new Uint8Array([2, 0, 0, 0, ...u64(lamports)]),
});

describe('decodeSolanaTransaction', () => {
  it('reads a transfer and a compute budget price down to their arguments', () => {
    const price: Instruction = {
      programAddress: computeBudgetProgram.address as never,
      data: new Uint8Array([3, ...u64(5n)]),
    };
    const decoded = decodeSolanaTransaction(wire([price, transfer(1_500n)]), registry);
    expect(decoded).toEqual({
      ok: true,
      leaves: [
        { program: computeBudgetProgram.address, name: 'setComputeUnitPrice', args: { microLamports: 5n }, index: 0 },
        { program: systemProgram.address, name: 'transfer', args: { from: A, to: B, lamports: 1_500n }, index: 1 },
      ],
    });
  });

  it('reads a checked token transfer with its mint and decimals', () => {
    const ix: Instruction = {
      programAddress: tokenProgram.address as never,
      accounts: [
        { address: B, role: AccountRole.WRITABLE },
        { address: MINT, role: AccountRole.READONLY },
        { address: A, role: AccountRole.WRITABLE },
        { address: A, role: AccountRole.READONLY_SIGNER },
      ],
      data: new Uint8Array([12, ...u64(7n), 6]),
    };
    const decoded = decodeSolanaTransaction(wire([ix]), registry);
    expect(decoded.ok && decoded.leaves[0]?.args).toMatchObject({ mint: MINT, amount: 7n, decimals: 6 });
  });

  it('refuses an unknown program, an unlisted instruction and data that does not decode', () => {
    const other: Instruction = { programAddress: MINT as never, data: new Uint8Array([1]) };
    expect(decodeSolanaTransaction(wire([other]), registry)).toEqual({
      ok: false,
      refusal: { reason: 'unknown-program', index: 0 },
    });
    const unlisted: Instruction = { programAddress: computeBudgetProgram.address as never, data: new Uint8Array([9]) };
    expect(decodeSolanaTransaction(wire([transfer(1n), unlisted]), registry)).toMatchObject({
      refusal: { reason: 'unknown-instruction', index: 1 },
    });
    const short: Instruction = { programAddress: computeBudgetProgram.address as never, data: new Uint8Array([3, 1]) };
    expect(decodeSolanaTransaction(wire([short]), registry)).toMatchObject({ refusal: { reason: 'undecodable' } });
  });

  it('refuses bytes that are not a transaction and a registry that lists a program twice', () => {
    expect(decodeSolanaTransaction(new Uint8Array([1, 2, 3]), registry)).toEqual({
      ok: false,
      refusal: { reason: 'malformed', index: null },
    });
    expect(() => createSolanaRegistry([systemProgram, systemProgram])).toThrow('registered twice');
  });
});
