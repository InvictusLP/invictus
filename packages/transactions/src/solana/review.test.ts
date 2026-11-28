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
import { createSolanaRegistry } from './decode.ts';
import { computeBudgetProgram, meteoraDammProgram, raydiumCpmmProgram, systemProgram } from './programs.ts';
import { reviewSolanaLiquidity, reviewSolanaSwap, wireDigest } from './review.ts';
import type { SolanaSimulation, SolanaSimulationPort } from './verify.ts';

const registry = createSolanaRegistry([systemProgram, computeBudgetProgram, raydiumCpmmProgram, meteoraDammProgram]);
// The accounts of the first instruction of the CPMM swap fixture: wallet, pool, the wallet's in and out accounts.
const keys = [
  '4doLPpDZn8rvwDDxsvuAjXhtUAZE967r5tqhfaWv761t',
  'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL',
  '9UQpPzgjju8DhHGcdnGDuXck4VGnHzGhRxT2NmEr6aS8',
  'B5oZhRDmdazrJoDSJSL9EQw6Fe9M46aG98bvXH3h1QNi',
  'D8VHvLJeBZJKZrpTGZLU44N9CgZenzkUzWrdz7zmiX9a',
  '9b6YxrQd2sNTFteBX5BAtDNQoVf8Q9gMrWNDe45NPB4i',
  '23chKG4iPjWdkQWLuaWyH9KtrHzAtxrR76EJxZyTzePq',
  '7yPuoR4WWrsy9A38hZvcs8Aj7ugRx4XbYTR53qyeB1nB',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'CzwzQw6eGr9RjF3ZLmEPxcxspSk6csRg9Gpvsnycz5eD',
  'So11111111111111111111111111111111111111112',
  'JAPSiUiJSEe51h6jx4f2wy8Msf9mQTjhvhmCu42oRu5h',
];
const WALLET = keys[0] as string;

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const wire = (instructions: Instruction[]) =>
  new Uint8Array(
    getTransactionEncoder().encode(
      compileTransaction(
        pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayer(address(WALLET), m),
          (m) =>
            setTransactionMessageLifetimeUsingBlockhash(
              { blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T' as never, lastValidBlockHeight: 1n },
              m,
            ),
          (m) => appendTransactionMessageInstructions(instructions, m),
        ),
      ),
    ),
  );
const swap: Instruction = {
  programAddress: raydiumCpmmProgram.address as never,
  accounts: keys.map((a, i) => ({
    address: address(a),
    role: i === 0 ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
  })),
  data: new Uint8Array([...Buffer.from('8fbe5adac41e33de', 'hex'), ...u64(100n), ...u64(90n)]),
};
const state = (mint: string, amount: bigint) => ({ mint, owner: WALLET, amount });
const simulation: SolanaSimulation = {
  slot: 7n,
  failed: false,
  accounts: {
    [keys[4] as string]: { before: state('A', 1_000n), after: state('A', 900n) },
    [keys[5] as string]: { before: state('B', 0n), after: state('B', 95n) },
  },
};
const counting = (answer: SolanaSimulation) => {
  const calls: number[] = [];
  const port: SolanaSimulationPort = {
    simulate: async () => {
      calls.push(1);
      return answer;
    },
  };
  return { port, calls };
};
const input = (bytes: Uint8Array, minimumOut = 92n) => ({ wire: bytes, registry, wallet: WALLET, minimumOut });

describe('reviewSolanaSwap', () => {
  it('passes a swap that decodes, reads as the wallet’s and holds to its simulation', async () => {
    const { port, calls } = counting(simulation);
    const review = await reviewSolanaSwap(port, input(wire([swap])));
    expect(review).toMatchObject({ ok: true, spent: 100n, received: 95n, slot: 7n });
    const bytes = wire([swap]);
    expect(review).toMatchObject({ digest: wireDigest(bytes) });
    expect(wireDigest(bytes)).toMatch(/^[0-9a-f]{64}$/);
    expect(wireDigest(new Uint8Array([...bytes, 0]))).not.toBe(wireDigest(bytes));
    expect(calls).toHaveLength(1);
  });

  it('stops before the simulation on a transaction it cannot read or that is not one swap', async () => {
    const { port, calls } = counting(simulation);
    expect(await reviewSolanaSwap(port, input(new Uint8Array([1, 2, 3])))).toEqual({
      ok: false,
      stage: 'decode',
      refusal: { reason: 'malformed', index: null },
    });
    const transfer: Instruction = {
      programAddress: systemProgram.address as never,
      accounts: [
        { address: address(WALLET), role: AccountRole.WRITABLE_SIGNER },
        { address: address(keys[1] as string), role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array([2, 0, 0, 0, ...u64(1n)]),
    };
    expect(await reviewSolanaSwap(port, input(wire([swap, transfer])))).toEqual({
      ok: false,
      stage: 'intent',
      reason: 'other-instruction',
    });
    expect(calls).toHaveLength(0);
  });

  it('refuses a swap whose simulation leaves less than the confirmed minimum', async () => {
    const { port } = counting(simulation);
    expect(await reviewSolanaSwap(port, input(wire([swap]), 96n))).toEqual({
      ok: false,
      stage: 'simulation',
      reason: 'below-minimum-out',
    });
  });

  it('reviews a DAMM v2 liquidity add the same way, holding it to the confirmed amounts', async () => {
    const dammKeys = Array.from({ length: 14 }, (_, i) => (i === 9 ? WALLET : (keys[i % 13] as string)));
    dammKeys[13] = 'So11111111111111111111111111111111111111112';
    const add: Instruction = {
      programAddress: meteoraDammProgram.address as never,
      accounts: dammKeys.map((a, i) => ({
        address: address(a),
        role: i === 9 ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
      })),
      data: new Uint8Array([
        ...Buffer.from('b59d59438fb63448', 'hex'),
        ...u64(5n),
        ...u64(0n),
        ...u64(60n),
        ...u64(40n),
      ]),
    };
    const bytes = wire([add]);
    const answer: SolanaSimulation = {
      slot: 3n,
      failed: false,
      accounts: {
        [dammKeys[2] as string]: {
          before: state(dammKeys[6] as string, 500n),
          after: state(dammKeys[6] as string, 450n),
        },
        [dammKeys[3] as string]: {
          before: state(dammKeys[7] as string, 500n),
          after: state(dammKeys[7] as string, 470n),
        },
      },
    };
    const { port, calls } = counting(answer);
    expect(
      await reviewSolanaLiquidity(port, { wire: bytes, registry, wallet: WALLET, confirmed: [60n, 40n] }),
    ).toMatchObject({
      ok: true,
      moved: [50n, 30n],
      slot: 3n,
      digest: wireDigest(bytes),
    });
    expect(await reviewSolanaLiquidity(port, { wire: bytes, registry, wallet: WALLET, confirmed: [49n, 40n] })).toEqual(
      {
        ok: false,
        stage: 'simulation',
        reason: 'outside-bounds',
      },
    );
    const before = calls.length;
    expect(
      await reviewSolanaLiquidity(port, { wire: new Uint8Array([9]), registry, wallet: WALLET, confirmed: [60n, 40n] }),
    ).toMatchObject({ ok: false, stage: 'decode' });
    expect(calls.length).toBe(before);
  });
});
