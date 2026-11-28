import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { describe, expect, it } from 'vitest';
import { buildCpmmSwapBaseInput } from './build.ts';
import { createSolanaRegistry, decodeSolanaTransaction } from './decode.ts';
import { swapIntent } from './intent.ts';
import { raydiumCpmmProgram } from './programs.ts';

// The accounts of the first instruction of the mainnet CPMM swap fixture (token 1 in, token 0 out).
const WALLET = '4doLPpDZn8rvwDDxsvuAjXhtUAZE967r5tqhfaWv761t';
const fixture = {
  authority: 'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL',
  ammConfig: '9UQpPzgjju8DhHGcdnGDuXck4VGnHzGhRxT2NmEr6aS8',
  pool: 'B5oZhRDmdazrJoDSJSL9EQw6Fe9M46aG98bvXH3h1QNi',
  inputAccount: 'D8VHvLJeBZJKZrpTGZLU44N9CgZenzkUzWrdz7zmiX9a',
  outputAccount: '9b6YxrQd2sNTFteBX5BAtDNQoVf8Q9gMrWNDe45NPB4i',
  inputVault: '23chKG4iPjWdkQWLuaWyH9KtrHzAtxrR76EJxZyTzePq',
  outputVault: '7yPuoR4WWrsy9A38hZvcs8Aj7ugRx4XbYTR53qyeB1nB',
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  inputMint: 'CzwzQw6eGr9RjF3ZLmEPxcxspSk6csRg9Gpvsnycz5eD',
  outputMint: 'So11111111111111111111111111111111111111112',
  observation: 'JAPSiUiJSEe51h6jx4f2wy8Msf9mQTjhvhmCu42oRu5h',
};
const build = (amountIn = 64_050_370_989n, minimumAmountOut = 0n) =>
  buildCpmmSwapBaseInput({
    wallet: WALLET,
    pool: fixture.pool,
    ammConfig: fixture.ammConfig,
    observation: fixture.observation,
    input: {
      account: fixture.inputAccount,
      vault: fixture.inputVault,
      mint: fixture.inputMint,
      program: fixture.token,
    },
    output: {
      account: fixture.outputAccount,
      vault: fixture.outputVault,
      mint: fixture.outputMint,
      program: fixture.token,
    },
    amountIn,
    minimumAmountOut,
  });

describe('buildCpmmSwapBaseInput', () => {
  it('names the accounts of the mainnet swap in their order, the authority derived, and the IDL’s data', async () => {
    const ix = await build();
    expect(ix.accounts?.map((a) => a.address)).toEqual([
      WALLET,
      fixture.authority,
      fixture.ammConfig,
      fixture.pool,
      fixture.inputAccount,
      fixture.outputAccount,
      fixture.inputVault,
      fixture.outputVault,
      fixture.token,
      fixture.token,
      fixture.inputMint,
      fixture.outputMint,
      fixture.observation,
    ]);
    // 8fbe5adac41e33de, then amount_in 64_050_370_989 and a minimum of 0, as the fixture's instruction.
    expect(Buffer.from(ix.data ?? []).toString('hex')).toBe(
      '8fbe5adac41e33de' + 'ad19b3e90e000000' + '0000000000000000',
    );
  });

  it('reads back through the decoder and the swap intent as the wallet’s exact-in swap', async () => {
    const ix = await build(1_000n, 900n);
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(WALLET), m),
      (m) =>
        setTransactionMessageLifetimeUsingBlockhash(
          { blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T' as never, lastValidBlockHeight: 1n },
          m,
        ),
      (m) => appendTransactionMessageInstructions([ix], m),
    );
    const wire = new Uint8Array(getTransactionEncoder().encode(compileTransaction(message)));
    const decoded = decodeSolanaTransaction(wire, createSolanaRegistry([raydiumCpmmProgram]));
    if (!decoded.ok) throw new Error(decoded.refusal.reason);
    expect(swapIntent(decoded.leaves, WALLET)).toMatchObject({
      ok: true,
      swap: {
        pool: fixture.pool,
        inputAccount: fixture.inputAccount,
        outputAccount: fixture.outputAccount,
        amountIn: 1_000n,
        minimumAmountOut: 900n,
      },
    });
  });

  it('refuses amounts a u64 cannot hold or an empty input', async () => {
    await expect(build(0n)).rejects.toThrow('range');
    await expect(build(1n << 64n)).rejects.toThrow('range');
    await expect(build(1n, -1n)).rejects.toThrow('range');
  });
});
