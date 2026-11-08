import {
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { describe, expect, it } from 'vitest';
import { ASSOCIATED_TOKEN, COMPUTE_BUDGET, SYSTEM, TOKEN } from './programs.ts';
import { decodeSolana, defaultSolanaPolicy, type SolanaPolicy } from './tree.ts';

const KEYS = [
  '4Nd1mYQqzzkzb7Y8DYrzGmYV2QxqzjYiXxJPzZ3JvXgs',
  '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
  '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
  'GrDMoeqMLFjeXQ24H56S1RLgT4R76jsuWCd6SvXyGPQ5',
  'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC7Ejer7q1y9V6',
];
const wallet = KEYS[0] as string;
const vault = KEYS[1] as string;
const stranger = KEYS[2] as string;
const policy: SolanaPolicy = { wallet, recipients: new Set([vault]), ...defaultSolanaPolicy };

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const ix = (programAddress: string, accounts: readonly string[], data: Uint8Array) => ({
  programAddress: programAddress as Address,
  accounts: accounts.map((a, i) => ({ address: a as Address, role: i === 0 ? 3 : 1 })),
  data,
});
const transfer = (from: string, to: string, lamports: bigint) =>
  ix(SYSTEM, [from, to], Uint8Array.from([2, 0, 0, 0, ...u64(lamports)]));
const tokenTransfer = (authority: string, to: string, amount: bigint) =>
  ix(TOKEN, [KEYS[3] as string, to, authority], Uint8Array.from([3, ...u64(amount)]));

function build(feePayer: string, instructions: ReturnType<typeof ix>[], version: 0 | 'legacy' = 0): Uint8Array {
  const message = pipe(
    createTransactionMessage({ version }),
    (m) => setTransactionMessageFeePayer(feePayer as Address, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: KEYS[4] as unknown as Blockhash, lastValidBlockHeight: 10n },
        m,
      ),
    (m) => appendTransactionMessageInstructions(instructions as never, m),
  );
  return new Uint8Array(getTransactionEncoder().encode(compileTransaction(message)));
}

describe('decodeSolana', () => {
  it('reads a legacy and a version-0 transaction into what each instruction does', () => {
    for (const version of [0, 'legacy'] as const) {
      const bytes = build(
        wallet,
        [
          ix(COMPUTE_BUDGET, [], Uint8Array.from([2, ...new Uint8Array(new Uint32Array([200_000]).buffer)])),
          ix(COMPUTE_BUDGET, [], Uint8Array.from([3, ...u64(5_000n)])),
          transfer(wallet, vault, 1_000n),
          tokenTransfer(wallet, vault, 42n),
        ],
        version,
      );
      const result = decodeSolana(bytes, policy);
      if (!result.ok) throw new Error(result.refusal.message);
      expect(result.blockhash).toBe(KEYS[4]);
      expect(result.leaves.map((leaf) => leaf.kind)).toEqual([
        'compute-limit',
        'compute-price',
        'sol-transfer',
        'token-transfer',
      ]);
      expect(result.leaves[2]).toMatchObject({ lamports: 1_000n, from: wallet, to: vault });
      expect(result.leaves[3]).toMatchObject({ amount: 42n, authority: wallet, destination: vault });
    }
  });

  it('refuses a fee payer that is not the wallet, a program that is not listed and trailing bytes', () => {
    expect(decodeSolana(build(stranger, [transfer(wallet, vault, 1n)]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'wrong-fee-payer' },
    });
    expect(decodeSolana(build(wallet, [ix(stranger, [vault], Uint8Array.of(1))]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'unknown-instruction', index: 0 },
    });
    const bytes = build(wallet, [transfer(wallet, vault, 1n)]);
    expect(decodeSolana(Uint8Array.from([...bytes, 0]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'malformed' },
    });
    expect(decodeSolana(bytes.subarray(0, 20), policy)).toMatchObject({ ok: false, refusal: { reason: 'malformed' } });
  });

  it('refuses SOL or tokens paid to an account the intent does not name, and a transfer signed by another', () => {
    expect(decodeSolana(build(wallet, [transfer(wallet, stranger, 1n)]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'unknown-recipient', index: 0 },
    });
    expect(decodeSolana(build(wallet, [tokenTransfer(wallet, stranger, 1n)]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'unknown-recipient' },
    });
    expect(decodeSolana(build(wallet, [tokenTransfer(stranger, vault, 1n)]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'wrong-authority' },
    });
    expect(decodeSolana(build(wallet, [transfer(stranger, vault, 1n)]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'wrong-authority' },
    });
  });

  it('refuses the instructions that hand control away: approve, set-authority, create-account, a close to someone else', () => {
    const accounts = [KEYS[3] as string, stranger, wallet];
    for (const tag of [4, 6, 7, 8]) {
      expect(
        decodeSolana(build(wallet, [ix(TOKEN, accounts, Uint8Array.from([tag, ...u64(1n)]))]), policy),
      ).toMatchObject({
        ok: false,
        refusal: { reason: 'unknown-instruction' },
      });
    }
    expect(
      decodeSolana(
        build(wallet, [ix(SYSTEM, [wallet, vault], Uint8Array.from([0, 0, 0, 0, ...u64(1n), ...u64(1n)]))]),
        policy,
      ),
    ).toMatchObject({ ok: false, refusal: { reason: 'unknown-instruction' } });
    expect(
      decodeSolana(build(wallet, [ix(TOKEN, [KEYS[3] as string, stranger, wallet], Uint8Array.of(9))]), policy),
    ).toMatchObject({
      ok: false,
      refusal: { reason: 'wrong-authority' },
    });
    expect(
      decodeSolana(build(wallet, [ix(TOKEN, [KEYS[3] as string, wallet, wallet], Uint8Array.of(9))]), policy).ok,
    ).toBe(true);
  });

  it('creates an associated account only for the wallet, and bounds the compute budget', () => {
    const create = (owner: string) =>
      ix(ASSOCIATED_TOKEN, [wallet, KEYS[3] as string, owner, KEYS[4] as string, SYSTEM, TOKEN], Uint8Array.of(1));
    expect(decodeSolana(build(wallet, [create(wallet)]), policy).ok).toBe(true);
    expect(decodeSolana(build(wallet, [create(stranger)]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'wrong-authority' },
    });
    const price = (n: bigint) => ix(COMPUTE_BUDGET, [], Uint8Array.from([3, ...u64(n)]));
    expect(decodeSolana(build(wallet, [price(2_000_000n)]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'budget-over-limit' },
    });
    expect(decodeSolana(build(wallet, [price(1n), price(2n)]), policy)).toMatchObject({
      ok: false,
      refusal: { reason: 'budget-repeated', index: 1 },
    });
    expect(
      decodeSolana(build(wallet, [transfer(wallet, vault, 1n), transfer(wallet, vault, 1n)]), {
        ...policy,
        maxInstructions: 1,
      }),
    ).toMatchObject({
      ok: false,
      refusal: { reason: 'too-many-instructions' },
    });
  });

  it('resolves a lookup table from the contents the caller read, and refuses a missing or short one', () => {
    const table = KEYS[3] as Address;
    const tables = { [table]: [vault as Address, stranger as Address] };
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(wallet as Address, m),
      (m) =>
        setTransactionMessageLifetimeUsingBlockhash(
          { blockhash: KEYS[4] as unknown as Blockhash, lastValidBlockHeight: 10n },
          m,
        ),
      (m) => appendTransactionMessageInstructions([transfer(wallet, vault, 5n)] as never, m),
      (m) => compressTransactionMessageUsingAddressLookupTables(m, tables),
    );
    const bytes = new Uint8Array(getTransactionEncoder().encode(compileTransaction(message)));
    const result = decodeSolana(bytes, policy, tables);
    if (!result.ok) throw new Error(result.refusal.message);
    expect(result.leaves[0]).toMatchObject({ kind: 'sol-transfer', to: vault, lamports: 5n });
    expect(decodeSolana(bytes, policy)).toMatchObject({ ok: false, refusal: { reason: 'lookup-table-missing' } });
    expect(decodeSolana(bytes, policy, { [table]: [] })).toMatchObject({
      ok: false,
      refusal: { reason: 'lookup-table-missing' },
    });
  });
});
