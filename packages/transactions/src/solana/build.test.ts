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
import {
  associatedTokenAddress,
  buildCpmmSwapBaseInput,
  buildDammSwap,
  buildDlmmAddLiquidity,
  buildDlmmRemoveLiquidity,
  buildDlmmSwap2,
  composeCpmmSwap,
  composeDammSwap,
  composeDlmmSwap,
  WRAPPED_SOL,
} from './build.ts';
import { createSolanaRegistry, decodeSolanaTransaction } from './decode.ts';
import { swapIntent } from './intent.ts';
import { liquidityIntent } from './liquidity.ts';
import {
  associatedTokenProgram,
  computeBudgetProgram,
  meteoraDammProgram,
  meteoraDlmmProgram,
  raydiumCpmmProgram,
  systemProgram,
  tokenProgram,
} from './programs.ts';
import { reviewSolanaSwap, wireDigest } from './review.ts';
import type { SolanaSimulation } from './verify.ts';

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

describe('composeCpmmSwap', () => {
  const registry = createSolanaRegistry([raydiumCpmmProgram, associatedTokenProgram, systemProgram, tokenProgram]);
  const compose = (inputMint: string, outputMint: string, createOutputAccount: boolean) =>
    composeCpmmSwap({
      wallet: WALLET,
      pool: fixture.pool,
      ammConfig: fixture.ammConfig,
      observation: fixture.observation,
      input: { vault: fixture.inputVault, mint: inputMint, program: fixture.token },
      output: { vault: fixture.outputVault, mint: outputMint, program: fixture.token },
      amountIn: 1_000n,
      minimumAmountOut: 900n,
      createOutputAccount,
      blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
      lastValidBlockHeight: 1n,
    });

  it('derives the wallet’s token accounts as the program does (the fixture’s two accounts)', async () => {
    expect(await associatedTokenAddress(WALLET, fixture.inputMint, fixture.token)).toBe(fixture.inputAccount);
    expect(await associatedTokenAddress(WALLET, WRAPPED_SOL, fixture.token)).toBe(fixture.outputAccount);
  });

  it('composes a wrapped SOL swap that creates its output account, and the review accepts every instruction of it', async () => {
    const wire = await compose(WRAPPED_SOL, fixture.inputMint, true);
    const inAccount = await associatedTokenAddress(WALLET, WRAPPED_SOL, fixture.token);
    const outAccount = await associatedTokenAddress(WALLET, fixture.inputMint, fixture.token);
    const simulation: SolanaSimulation = {
      slot: 1n,
      failed: false,
      accounts: {
        [inAccount]: { before: null, after: { mint: WRAPPED_SOL, owner: WALLET, amount: 0n } },
        [outAccount]: { before: null, after: { mint: fixture.inputMint, owner: WALLET, amount: 950n } },
      },
    };
    // The wrapped account is created and funded with exactly the amount in, then the swap spends all of it.
    const review = await reviewSolanaSwap(
      { simulate: async () => simulation },
      { wire, registry, wallet: WALLET, minimumOut: 900n },
    );
    expect(review).toMatchObject({ ok: true, spent: 1_000n, received: 950n, digest: wireDigest(wire) });
    const decoded = decodeSolanaTransaction(wire, registry);
    expect(decoded.ok && decoded.leaves.map((l) => l.name)).toEqual([
      'createIdempotent',
      'transfer',
      'syncNative',
      'createIdempotent',
      'swapBaseInput',
    ]);
    if (!decoded.ok) throw new Error('refused');
    expect(swapIntent(decoded.leaves, WALLET)).toMatchObject({
      ok: true,
      swap: { amountIn: 1_000n, created: { [inAccount]: WRAPPED_SOL, [outAccount]: fixture.inputMint } },
    });
  });

  it('puts the compute budget first when asked, which the review reads and allows, and refuses a bad one', async () => {
    const base = {
      wallet: WALLET,
      pool: fixture.pool,
      ammConfig: fixture.ammConfig,
      observation: fixture.observation,
      input: { vault: fixture.inputVault, mint: fixture.inputMint, program: fixture.token },
      output: { vault: fixture.outputVault, mint: WRAPPED_SOL, program: fixture.token },
      amountIn: 1_000n,
      minimumAmountOut: 900n,
      createOutputAccount: false,
      blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
      lastValidBlockHeight: 1n,
    };
    const wire = await composeCpmmSwap({ ...base, priority: { unitLimit: 120_000, microLamports: 5_000n } });
    const decoded = decodeSolanaTransaction(wire, createSolanaRegistry([raydiumCpmmProgram, computeBudgetProgram]));
    expect(decoded.ok && decoded.leaves.map((l) => [l.name, l.args])).toEqual([
      ['setComputeUnitLimit', { units: 120_000 }],
      ['setComputeUnitPrice', { microLamports: 5_000n }],
      ['swapBaseInput', expect.anything()],
    ]);
    if (!decoded.ok) throw new Error('refused');
    expect(swapIntent(decoded.leaves, WALLET)).toMatchObject({ ok: true });
    for (const priority of [
      { unitLimit: 0, microLamports: 1n },
      { unitLimit: 1.5, microLamports: 1n },
      { unitLimit: 1, microLamports: -1n },
    ])
      await expect(composeCpmmSwap({ ...base, priority })).rejects.toThrow('priority');
  });

  it('composes a plain token swap without wrapping', async () => {
    const wire = await compose(fixture.inputMint, WRAPPED_SOL, false);
    const decoded = decodeSolanaTransaction(wire, registry);
    expect(decoded.ok && decoded.leaves.map((l) => l.name)).toEqual(['swapBaseInput']);
  });
});

// The accounts of the DAMM v2 swap fixture: the wallet pays token A (its ATA) and receives wrapped SOL (token B).
const damm = {
  wallet: '9fmHvjNftefxdFHy84DX8bGbaGccdGJTS1ordSwHf939',
  pool: 'KNN22zutuTfb5vnytFnJMBeg8GGdz6KZBtzXVMymGEA',
  tokenA: {
    vault: 'CCC6Hm5hfyDJMHDZqUVMgyuV5iKkM5LAPvXPyB2sRn4h',
    mint: '8wK3iNW5BCLdFsQLvKKHBHfBhKLEphcfWXjbZHz1Bhsd',
    program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  },
  tokenB: {
    vault: 'aJBRcixU96XLPDHbsFYoEqaS8u9TK61oXpDDqQ2f3oy',
    mint: 'So11111111111111111111111111111111111111112',
    program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  },
  inputAccount: '8DDH1qXNeyjKcYuQFHw81mzxcQLPw4ETuoK2jno25f3G',
  outputAccount: 'BjgEsPZztwqqjCEzyFc2RAKzPavBjxiQGgXoGxFkGK1B',
};

describe('buildDammSwap', () => {
  it('names the accounts of the mainnet swap, the pool and event authorities as it does, and its data', async () => {
    const ix = await buildDammSwap({ ...damm, amountIn: 42_901_109_329n, minimumAmountOut: 2n });
    const keys = ix.accounts?.map((a) => a.address);
    expect(keys?.slice(0, 11)).toEqual([
      'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC',
      damm.pool,
      damm.inputAccount,
      damm.outputAccount,
      damm.tokenA.vault,
      damm.tokenB.vault,
      damm.tokenA.mint,
      damm.tokenB.mint,
      damm.wallet,
      damm.tokenA.program,
      damm.tokenB.program,
    ]);
    // The fixture's referral account is the output account; this one names none (the program's own address).
    expect(keys?.slice(11)).toEqual([
      meteoraDammProgram.address,
      '3rmHSu74h1ZcmAisVcWerTCiRDQbUrBKmcwptYGjHfet',
      meteoraDammProgram.address,
    ]);
    expect(Buffer.from(ix.data ?? []).toString('hex')).toBe(
      'f8c69e91e17587c8' + '51fa1afd09000000' + '0200000000000000',
    );
  });

  it('composes a swap by token A through the derived accounts and reads back as the wallet’s swap', async () => {
    const wire = await composeDammSwap({
      ...damm,
      pays: 'a',
      amountIn: 1_000n,
      minimumAmountOut: 900n,
      createOutputAccount: false,
      blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
      lastValidBlockHeight: 1n,
    });
    const decoded = decodeSolanaTransaction(wire, createSolanaRegistry([meteoraDammProgram]));
    if (!decoded.ok) throw new Error(decoded.refusal.reason);
    expect(swapIntent(decoded.leaves, damm.wallet)).toMatchObject({
      ok: true,
      swap: { pool: damm.pool, inputAccount: damm.inputAccount, outputAccount: damm.outputAccount, amountIn: 1_000n },
    });
    await expect(buildDammSwap({ ...damm, amountIn: 0n, minimumAmountOut: 0n })).rejects.toThrow('range');
  });
});

// The accounts of the DLMM swap2 fixture: the wallet pays token X (wrapped SOL) and receives token Y (USDC).
const dlmm = {
  wallet: 'DDyDDYFniwBYKfMzoL61Yyc53Xa5N5znNWKGLjxyAh69',
  pool: 'HTvjzsfX3yU6BUodCjZ5vZkUrAxMDTrBs3CJaq43ashR',
  reserveX: 'H7j5NPopj3tQvDg4N8CxwtYciTn3e8AEV6wSVrxpyDUc',
  reserveY: 'HbYjRzx7teCxqW3unpXBEcNHhfVZvW2vW9MQ99TkizWt',
  tokenX: { mint: 'So11111111111111111111111111111111111111112', program: fixture.token },
  tokenY: { mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', program: fixture.token },
  inputAccount: '9fHxAXAp3DvvHR72Ns5JwLp87cuaQ9NwsfiprrtXUYvV',
  outputAccount: 'FUUdKYcikaWFes83Vkd8R9hQXpTGUz4dc89EpKVJrSG5',
  bitmapExtension: '9HcJeBEsq5px2bYZbdo7vzQWVsPK3SHTkchy42hBn7HC',
  binArrayIndexes: [-345],
};

describe('buildDlmmSwap2', () => {
  it('names the accounts of the mainnet swap: the oracle, event authority and bin array derived, its data', async () => {
    const ix = await buildDlmmSwap2({ ...dlmm, amountIn: 14_375_946n, minimumAmountOut: 0n });
    expect(ix.accounts?.map((a) => a.address)).toEqual([
      dlmm.pool,
      dlmm.bitmapExtension,
      dlmm.reserveX,
      dlmm.reserveY,
      dlmm.inputAccount,
      dlmm.outputAccount,
      dlmm.tokenX.mint,
      dlmm.tokenY.mint,
      'EgEYXef2FCoEYLHJJW74dMbom1atLXo6KwPuA6mSATYA',
      meteoraDlmmProgram.address,
      dlmm.wallet,
      fixture.token,
      fixture.token,
      'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
      'D1ZN9Wj1fRSUQfCjhvnu1hqDMT7hzjzBBpi12nVniYD6',
      meteoraDlmmProgram.address,
      'CW5EJ1auunDncHq5EBamDTLBCvEm5JfamuBDdYRMouwR',
    ]);
    expect(Buffer.from(ix.data ?? []).toString('hex')).toBe(
      '414b3f4ceb5b5b88' + '0a5cdb0000000000' + '0000000000000000' + '00000000',
    );
  });

  it('derives the wallet’s accounts, composes, and reads back as the wallet’s swap; refuses no bin array', async () => {
    const base = {
      ...dlmm,
      pays: 'x' as const,
      amountIn: 1_000n,
      minimumAmountOut: 900n,
      createOutputAccount: true,
      blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T',
      lastValidBlockHeight: 1n,
    };
    const wire = await composeDlmmSwap(base);
    const decoded = decodeSolanaTransaction(
      wire,
      createSolanaRegistry([meteoraDlmmProgram, associatedTokenProgram, systemProgram, tokenProgram]),
    );
    if (!decoded.ok) throw new Error(decoded.refusal.reason);
    expect(decoded.leaves.map((l) => l.name)).toEqual([
      'createIdempotent',
      'transfer',
      'syncNative',
      'createIdempotent',
      'swap2',
    ]);
    expect(swapIntent(decoded.leaves, dlmm.wallet)).toMatchObject({ ok: true, swap: { amountIn: 1_000n } });
    await expect(composeDlmmSwap({ ...base, binArrayIndexes: [] })).rejects.toThrow('bin arrays');
    await expect(buildDlmmSwap2({ ...dlmm, amountIn: 0n, minimumAmountOut: 0n })).rejects.toThrow('range');
  });
});

describe('DLMM liquidity builders', () => {
  const position = {
    wallet: dlmm.wallet,
    pool: dlmm.pool,
    position: 'Fq4JVW8WoVd5ZtEsYV56q4ZQkBGkKnbCrxgj2bwQGNZ9',
    reserveX: dlmm.reserveX,
    reserveY: dlmm.reserveY,
    tokenX: dlmm.tokenX,
    tokenY: dlmm.tokenY,
    userTokenX: dlmm.inputAccount,
    userTokenY: dlmm.outputAccount,
    binArrayIndexes: [-345, -344],
  };
  const wireOf = (ix: Awaited<ReturnType<typeof buildDlmmAddLiquidity>>) => {
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(dlmm.wallet), m),
      (m) =>
        setTransactionMessageLifetimeUsingBlockhash(
          { blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T' as never, lastValidBlockHeight: 1n },
          m,
        ),
      (m) => appendTransactionMessageInstructions([ix], m),
    );
    return new Uint8Array(getTransactionEncoder().encode(compileTransaction(message)));
  };
  const registry = createSolanaRegistry([meteoraDlmmProgram]);

  it('builds an add that the decoder and the liquidity intent read back as the wallet’s', async () => {
    const ix = await buildDlmmAddLiquidity({
      ...position,
      amountX: 1_000n,
      amountY: 2_000n,
      activeId: -24_000,
      maxActiveBinSlippage: 3,
      minBinId: -24_010,
      maxBinId: -23_990,
      strategy: 'SpotBalanced',
    });
    const decoded = decodeSolanaTransaction(wireOf(ix), registry);
    if (!decoded.ok) throw new Error(decoded.refusal.reason);
    expect(decoded.leaves[0]).toMatchObject({
      name: 'addLiquidityByStrategy2',
      args: {
        amountX: 1_000n,
        amountY: 2_000n,
        activeId: -24_000,
        minBinId: -24_010,
        maxBinId: -23_990,
        strategyType: 3,
      },
    });
    expect(liquidityIntent(decoded.leaves, dlmm.wallet)).toMatchObject({
      ok: true,
      intent: { kind: 'add', position: position.position, bounds: [1_000n, 2_000n] },
    });
  });

  it('builds a removal read back the same way, and refuses an empty or out of range request', async () => {
    const ix = await buildDlmmRemoveLiquidity({ ...position, fromBinId: -24_010, toBinId: -23_990, bps: 2_500 });
    const decoded = decodeSolanaTransaction(wireOf(ix), registry);
    if (!decoded.ok) throw new Error(decoded.refusal.reason);
    expect(decoded.leaves[0]).toMatchObject({
      name: 'removeLiquidityByRange2',
      args: { fromBinId: -24_010, toBinId: -23_990, bpsToRemove: 2_500 },
    });
    expect(liquidityIntent(decoded.leaves, dlmm.wallet)).toMatchObject({ ok: true, intent: { kind: 'remove' } });

    const add = {
      ...position,
      amountX: 1n,
      amountY: 0n,
      activeId: 0,
      maxActiveBinSlippage: 0,
      minBinId: 0,
      maxBinId: 0,
    };
    await expect(buildDlmmAddLiquidity({ ...add, strategy: 'SpotOneSide', amountX: 0n })).rejects.toThrow('amount');
    await expect(buildDlmmAddLiquidity({ ...add, strategy: 'SpotOneSide', minBinId: 5 })).rejects.toThrow('range');
    await expect(buildDlmmAddLiquidity({ ...add, strategy: 'Nope' as never })).rejects.toThrow('range');
    await expect(buildDlmmAddLiquidity({ ...add, strategy: 'SpotOneSide', binArrayIndexes: [] })).rejects.toThrow(
      'bin arrays',
    );
    await expect(buildDlmmRemoveLiquidity({ ...position, fromBinId: 0, toBinId: 1, bps: 0 })).rejects.toThrow('range');
    await expect(buildDlmmRemoveLiquidity({ ...position, fromBinId: 0, toBinId: 1, bps: 10_001 })).rejects.toThrow(
      'range',
    );
    await expect(buildDlmmRemoveLiquidity({ ...position, fromBinId: 2, toBinId: 1, bps: 1 })).rejects.toThrow('range');
  });
});
