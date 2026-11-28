import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getTransactionEncoder,
  type Instruction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { describe, expect, it } from 'vitest';
import { createSolanaRegistry, decodeSolanaTransaction } from './decode.ts';
import {
  associatedTokenProgram,
  computeBudgetProgram,
  meteoraDammProgram,
  meteoraDlmmProgram,
  raydiumClmmProgram,
  raydiumCpmmProgram,
  systemProgram,
  tokenProgram,
} from './programs.ts';

const registry = createSolanaRegistry([
  associatedTokenProgram,
  systemProgram,
  tokenProgram,
  computeBudgetProgram,
  raydiumCpmmProgram,
  raydiumClmmProgram,
  meteoraDlmmProgram,
  meteoraDammProgram,
]);
const A = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T');
const B = address('8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR');
const MINT = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

function wire(instructions: Instruction[], tables?: Record<string, string[]>): Uint8Array {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(A, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T' as never, lastValidBlockHeight: 1n },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => (tables ? compressTransactionMessageUsingAddressLookupTables(m, tables as never) : m),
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

  it('reads a DLMM position opening and closing as the pinned IDL lays them out', () => {
    const key = (i: number) => address(`${'1'.repeat(31)}${'123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[i]}`);
    const ix = (disc: string, tail: number[], count: number): Instruction => ({
      programAddress: meteoraDlmmProgram.address as never,
      accounts: Array.from({ length: count }, (_, i) => ({
        address: key(i),
        role: i === 0 ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
      })),
      data: new Uint8Array([...Buffer.from(disc, 'hex'), ...tail]),
    });
    const i32 = (n: number) => [...new Uint8Array(new Int32Array([n]).buffer)];
    const opened = decodeSolanaTransaction(wire([ix('8f13f291d50f6873', [...i32(-5), ...i32(11)], 7)]), registry);
    expect(opened.ok && opened.leaves[0]).toMatchObject({
      name: 'initializePosition2',
      args: { payer: key(0), position: key(1), pool: key(2), owner: key(3), lowerBinId: -5, width: 11 },
    });
    for (const disc of ['ae5a2373ba2893e2', '3b7cd4765b986e9d']) {
      const closed = decodeSolanaTransaction(wire([ix(disc, [], 5)]), registry);
      expect(closed.ok && closed.leaves[0]).toMatchObject({
        args: { position: key(0), sender: key(1), rentReceiver: key(2) },
      });
    }
    for (const bad of [
      ix('8f13f291d50f6873', [...i32(-5), ...i32(0)], 7),
      ix('8f13f291d50f6873', [...i32(-5), ...i32(5)], 6),
      ix('ae5a2373ba2893e2', [], 4),
      ix('ae5a2373ba2893e2', [1], 5),
    ])
      expect(decodeSolanaTransaction(wire([bad]), registry)).toMatchObject({ ok: false });
  });

  it('reads a token account creation and a wrapped SOL sync, and refuses them with other data or accounts', () => {
    const key = (i: number) => address(`${'1'.repeat(31)}${'123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[i]}`);
    const ix = (program: string, data: number[], count: number): Instruction => ({
      programAddress: program as never,
      accounts: Array.from({ length: count }, (_, i) => ({
        address: key(i),
        role: i === 0 ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
      })),
      data: new Uint8Array(data),
    });
    const created = decodeSolanaTransaction(wire([ix(associatedTokenProgram.address, [1], 6)]), registry);
    expect(created.ok && created.leaves[0]).toMatchObject({
      name: 'createIdempotent',
      args: { payer: key(0), account: key(1), owner: key(2), mint: key(3) },
    });
    const synced = decodeSolanaTransaction(wire([ix(tokenProgram.address, [17], 1)]), registry);
    expect(synced.ok && synced.leaves[0]).toMatchObject({ name: 'syncNative', args: { account: key(0) } });
    // `Create` (0), a longer payload, and the wrong account counts are not read.
    for (const bad of [
      ix(associatedTokenProgram.address, [0], 6),
      ix(associatedTokenProgram.address, [1, 0], 6),
      ix(associatedTokenProgram.address, [1], 5),
      ix(tokenProgram.address, [17, 0], 1),
      ix(tokenProgram.address, [17], 2),
    ])
      expect(decodeSolanaTransaction(wire([bad]), registry)).toMatchObject({ ok: false });
  });

  it('refuses a message that reads accounts through an address lookup table', () => {
    const table = { [MINT]: [B] };
    expect(decodeSolanaTransaction(wire([transfer(1n)], table), registry)).toEqual({
      ok: false,
      refusal: { reason: 'lookup-table', index: null },
    });
  });

  it('refuses bytes that are not a transaction and a registry that lists a program twice', () => {
    expect(decodeSolanaTransaction(new Uint8Array([1, 2, 3]), registry)).toEqual({
      ok: false,
      refusal: { reason: 'malformed', index: null },
    });
    expect(() => createSolanaRegistry([systemProgram, systemProgram])).toThrow('registered twice');
  });

  it('reads a Raydium CPMM exact-in swap as read from mainnet, and refuses a swap it does not list', () => {
    // The instruction of mainnet transaction 5caH3tNS9E… (the first of the CPMM swap fixture): accounts and amounts.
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
    ].map((a) => address(a));
    const swap = (disc: string): Instruction => ({
      programAddress: raydiumCpmmProgram.address as never,
      accounts: keys.map((a, i) => ({
        address: a,
        role: i === 0 ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
      })),
      data: new Uint8Array([...Buffer.from(disc, 'hex'), ...u64(64_050_370_989n), ...u64(0n)]),
    });
    const decoded = decodeSolanaTransaction(wire([swap('8fbe5adac41e33de')]), registry);
    expect(decoded.ok && decoded.leaves[0]).toMatchObject({
      name: 'swapBaseInput',
      args: {
        pool: keys[3],
        inputMint: keys[10],
        outputMint: keys[11],
        amountIn: 64_050_370_989n,
        minimumAmountOut: 0n,
      },
    });
    expect(decodeSolanaTransaction(wire([swap('37d96256a34ab4ad')]), registry)).toMatchObject({
      refusal: { reason: 'unknown-instruction' },
    });
  });

  it('reads a Meteora DLMM swap2 and a DAMM v2 swap with the data of real mainnet instructions', () => {
    const accountsOf = (keys: string[], signer: number) =>
      keys.map((a, i) => ({
        address: address(a),
        role:
          i === signer
            ? AccountRole.WRITABLE_SIGNER
            : (a.length === 43 && a.startsWith('LBUZ')) || a.startsWith('cpam')
              ? AccountRole.READONLY
              : AccountRole.WRITABLE,
      }));
    const hex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));
    const dlmmKeys = [
      'HTvjzsfX3yU6BUodCjZ5vZkUrAxMDTrBs3CJaq43ashR',
      '9HcJeBEsq5px2bYZbdo7vzQWVsPK3SHTkchy42hBn7HC',
      'H7j5NPopj3tQvDg4N8CxwtYciTn3e8AEV6wSVrxpyDUc',
      'HbYjRzx7teCxqW3unpXBEcNHhfVZvW2vW9MQ99TkizWt',
      '9fHxAXAp3DvvHR72Ns5JwLp87cuaQ9NwsfiprrtXUYvV',
      'FUUdKYcikaWFes83Vkd8R9hQXpTGUz4dc89EpKVJrSG5',
      'So11111111111111111111111111111111111111112',
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      'EgEYXef2FCoEYLHJJW74dMbom1atLXo6KwPuA6mSATYA',
      'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
      'DDyDDYFniwBYKfMzoL61Yyc53Xa5N5znNWKGLjxyAh69',
      'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
      'D1ZN9Wj1fRSUQfCjhvnu1hqDMT7hzjzBBpi12nVniYD6',
      'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
      'CW5EJ1auunDncHq5EBamDTLBCvEm5JfamuBDdYRMouwR',
    ];
    const dlmm: Instruction = {
      programAddress: meteoraDlmmProgram.address as never,
      accounts: accountsOf(dlmmKeys, 10),
      data: hex('414b3f4ceb5b5b88' + '0a5cdb0000000000' + '0000000000000000' + '00000000'),
    };
    const decoded = decodeSolanaTransaction(wire([dlmm]), registry);
    expect(decoded.ok && decoded.leaves[0]).toMatchObject({
      name: 'swap2',
      args: { pool: dlmmKeys[0], user: dlmmKeys[10], amountIn: 14_375_946n, minimumAmountOut: 0n },
    });
    const withHook = { ...dlmm, data: hex('414b3f4ceb5b5b88' + '0a5cdb0000000000' + '0000000000000000' + '01000000') };
    expect(decodeSolanaTransaction(wire([withHook]), registry)).toMatchObject({ refusal: { reason: 'undecodable' } });

    const dammKeys = [
      'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC',
      'KNN22zutuTfb5vnytFnJMBeg8GGdz6KZBtzXVMymGEA',
      '8DDH1qXNeyjKcYuQFHw81mzxcQLPw4ETuoK2jno25f3G',
      'BjgEsPZztwqqjCEzyFc2RAKzPavBjxiQGgXoGxFkGK1B',
      'CCC6Hm5hfyDJMHDZqUVMgyuV5iKkM5LAPvXPyB2sRn4h',
      'aJBRcixU96XLPDHbsFYoEqaS8u9TK61oXpDDqQ2f3oy',
      '8wK3iNW5BCLdFsQLvKKHBHfBhKLEphcfWXjbZHz1Bhsd',
      'So11111111111111111111111111111111111111112',
      '9fmHvjNftefxdFHy84DX8bGbaGccdGJTS1ordSwHf939',
      'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      'BjgEsPZztwqqjCEzyFc2RAKzPavBjxiQGgXoGxFkGK1B',
      '3rmHSu74h1ZcmAisVcWerTCiRDQbUrBKmcwptYGjHfet',
      'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG',
    ];
    const damm: Instruction = {
      programAddress: meteoraDammProgram.address as never,
      accounts: accountsOf(dammKeys, 8),
      data: hex('f8c69e91e17587c8' + '51fa1afd09000000' + '0200000000000000'),
    };
    const dammDecoded = decodeSolanaTransaction(wire([damm]), registry);
    expect(dammDecoded.ok && dammDecoded.leaves[0]).toMatchObject({
      name: 'swap',
      args: {
        pool: dammKeys[1],
        payer: dammKeys[8],
        referralAccount: dammKeys[11],
        amountIn: 42_901_109_329n,
        minimumAmountOut: 2n,
      },
    });
  });

  it('reads a Raydium CLMM swap_v2 with the data of a real mainnet instruction', () => {
    const keys = [
      'Em8J3gBWapfVBGVhVipwQnLrqCvnWBnLajw6XFsFECPF',
      '3h2e43PunVA5K34vwKCLHWhZF4aZpyaC9RmxvshGAQpL',
      '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv',
      '9xBARaHwRMLVaLe3L3RfwmZt1WZ2sj4qXcbtpcyf3Nkt',
      'GFm3aYzGPzhPgKSzDzELDxQ6BVQwKmwL3R7kxgL1sPAy',
      '5it83u57VRrVgc51oNV19TTmAJuffPx5GtGwQr7gQNUo',
      '4ct7br2vTPzfdmY3S5HLtTxcGSBfn6pnw98hsS6v359A',
      '3Y695CuQ8AP4anbwAqiEBeQF9KxqHFr8piEwvw3UePnQ',
      'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
      'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      'So11111111111111111111111111111111111111112',
      '4NFvUKqknMpoe6CWTzK758B8ojVLzURL5pC6MtiaJ8TQ',
    ];
    const data = (flag: string) =>
      new Uint8Array(
        Buffer.from(
          `2b04ed0b1ac91e62${'50bb250100000000'}${'0000000000000000'}${'9a57694ea91a5c84b1c4feff00000000'}${flag}`,
          'hex',
        ),
      );
    const swap = (flag: string): Instruction => ({
      programAddress: raydiumClmmProgram.address as never,
      accounts: keys.map((a, i) => ({
        address: address(a),
        role: i === 0 ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
      })),
      data: data(flag),
    });
    const decoded = decodeSolanaTransaction(wire([swap('01')]), registry);
    expect(decoded.ok && decoded.leaves[0]).toMatchObject({
      name: 'swapV2',
      args: {
        pool: keys[2],
        inputMint: keys[11],
        outputMint: keys[12],
        amount: 19_250_000n,
        otherAmountThreshold: 0n,
        sqrtPriceLimitX64: 79_226_673_521_066_979_257_578_248_090n,
        isBaseInput: true,
      },
    });
    expect(decodeSolanaTransaction(wire([swap('02')]), registry)).toMatchObject({ refusal: { reason: 'undecodable' } });
  });

  it('reads a DAMM v2 add and remove liquidity as the SDK’s bundled IDL lays them out', () => {
    const key = (i: number) => address(`${'1'.repeat(31)}${'123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[i]}`);
    const instruction = (disc: string, count: number, signer: number): Instruction => ({
      programAddress: meteoraDammProgram.address as never,
      accounts: Array.from({ length: count }, (_, i) => ({
        address: key(i),
        role: i === signer ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
      })),
      data: new Uint8Array([...Buffer.from(disc, 'hex'), ...u64(7n), ...u64(1n), ...u64(5n), ...u64(6n)]),
    });
    const added = decodeSolanaTransaction(wire([instruction('b59d59438fb63448', 14, 9)]), registry);
    expect(added.ok && added.leaves[0]).toMatchObject({
      name: 'addLiquidity',
      args: {
        pool: key(0),
        position: key(1),
        owner: key(9),
        tokenAMint: key(6),
        tokenBMint: key(7),
        liquidityDelta: 7n + (1n << 64n),
        tokenAAmountThreshold: 5n,
        tokenBAmountThreshold: 6n,
      },
    });
    const removed = decodeSolanaTransaction(wire([instruction('5055d14818ceb16c', 15, 10)]), registry);
    expect(removed.ok && removed.leaves[0]).toMatchObject({
      name: 'removeLiquidity',
      args: { pool: key(1), position: key(2), owner: key(10), tokenAMint: key(7), tokenBMint: key(8) },
    });
    expect(decodeSolanaTransaction(wire([instruction('5055d14818ceb16c', 14, 9)]), registry)).toMatchObject({
      refusal: { reason: 'undecodable' },
    });
  });

  it('reads a Raydium CLMM increase and decrease liquidity v2 as the vendor IDL lays them out', () => {
    const key = (i: number) => address(`${'1'.repeat(31)}${'123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[i]}`);
    const instruction = (disc: string, count: number, tail: number[]): Instruction => ({
      programAddress: raydiumClmmProgram.address as never,
      accounts: Array.from({ length: count }, (_, i) => ({
        address: key(i),
        role: i === 0 ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
      })),
      data: new Uint8Array([...Buffer.from(disc, 'hex'), ...u64(7n), ...u64(1n), ...u64(5n), ...u64(6n), ...tail]),
    });
    const increased = decodeSolanaTransaction(wire([instruction('851d59df45eeb00a', 15, [1, 1])]), registry);
    expect(increased.ok && increased.leaves[0]).toMatchObject({
      name: 'increaseLiquidityV2',
      args: {
        owner: key(0),
        pool: key(2),
        mint0: key(13),
        mint1: key(14),
        liquidity: 7n + (1n << 64n),
        amount0Max: 5n,
      },
    });
    const decreased = decodeSolanaTransaction(wire([instruction('3a7fbc3e4f52c460', 17, [])]), registry);
    expect(decreased.ok && decreased.leaves[0]).toMatchObject({
      name: 'decreaseLiquidityV2',
      args: { owner: key(0), pool: key(3), mint0: key(14), mint1: key(15), amount1Min: 6n },
    });
    expect(decodeSolanaTransaction(wire([instruction('851d59df45eeb00a', 15, [2])]), registry)).toMatchObject({
      refusal: { reason: 'undecodable' },
    });
    expect(decodeSolanaTransaction(wire([instruction('3a7fbc3e4f52c460', 15, [])]), registry)).toMatchObject({
      refusal: { reason: 'undecodable' },
    });
  });

  it('reads a Meteora DLMM add by strategy and remove by range as the pinned IDL lays them out', () => {
    const key = (i: number) => address(`${'1'.repeat(31)}${'123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[i]}`);
    const keys = Array.from({ length: 17 }, (_, i) => key(i));
    const accounts = keys.map((a, i) => ({
      address: a,
      role: i === 9 ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
    }));
    const i32 = (n: number) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setInt32(0, n, true);
      return [...b];
    };
    const add: Instruction = {
      programAddress: meteoraDlmmProgram.address as never,
      accounts,
      data: new Uint8Array([
        ...Buffer.from('03dd95da6f8d76d5', 'hex'),
        ...u64(1_000n),
        ...u64(2_000n),
        ...i32(-5),
        ...i32(3),
        ...i32(-10),
        ...i32(10),
        6,
        ...new Uint8Array(64),
        0,
        0,
        0,
        0,
      ]),
    };
    const added = decodeSolanaTransaction(wire([add]), registry);
    expect(added.ok && added.leaves[0]).toMatchObject({
      name: 'addLiquidityByStrategy2',
      args: {
        amountX: 1_000n,
        amountY: 2_000n,
        activeId: -5,
        maxActiveBinSlippage: 3,
        minBinId: -10,
        maxBinId: 10,
        strategyType: 6,
        sender: keys[9],
      },
    });
    const remove: Instruction = {
      programAddress: meteoraDlmmProgram.address as never,
      accounts,
      data: new Uint8Array([...Buffer.from('cc02c391359191cd', 'hex'), ...i32(-2), ...i32(4), 0x10, 0x27, 0, 0, 0, 0]),
    };
    const removed = decodeSolanaTransaction(wire([remove]), registry);
    expect(removed.ok && removed.leaves[0]).toMatchObject({
      name: 'removeLiquidityByRange2',
      args: { fromBinId: -2, toBinId: 4, bpsToRemove: 10_000 },
    });
    const zero = {
      ...remove,
      data: new Uint8Array([...Buffer.from('cc02c391359191cd', 'hex'), ...i32(-2), ...i32(4), 0, 0, 0, 0, 0, 0]),
    };
    expect(decodeSolanaTransaction(wire([zero]), registry)).toMatchObject({ refusal: { reason: 'undecodable' } });
  });
});
