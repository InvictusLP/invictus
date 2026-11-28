import { address, getAddressEncoder } from '@solana/kit';
import { describe, expect, it } from 'vitest';
import { createSolanaSimulationPort, tokenAccountOf } from './port.ts';

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const OWNER = '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T';

function tokenAccount(amount: bigint, owner = TOKEN, size = 165) {
  const data = new Uint8Array(size);
  data.set(getAddressEncoder().encode(address(MINT)), 0);
  data.set(getAddressEncoder().encode(address(OWNER)), 32);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  return { owner, data };
}

describe('tokenAccountOf', () => {
  it('reads mint, owner and balance, and nothing from what is not a token account', () => {
    expect(tokenAccountOf(tokenAccount(77n))).toEqual({ mint: MINT, owner: OWNER, amount: 77n });
    expect(tokenAccountOf(tokenAccount(1n, '11111111111111111111111111111111'))).toBeNull();
    expect(tokenAccountOf(tokenAccount(1n, TOKEN, 100))).toBeNull();
    expect(tokenAccountOf(null)).toBeNull();
  });
});

describe('createSolanaSimulationPort', () => {
  it('reads before, then after at no earlier a slot, and pairs the token accounts by key', async () => {
    const asked: number[] = [];
    const port = createSolanaSimulationPort({
      before: async () => ({ slot: 10, accounts: [tokenAccount(100n), null] }),
      after: async (_wire, _keys, minSlot) => {
        asked.push(minSlot);
        return { slot: 11, failed: false, accounts: [tokenAccount(40n), tokenAccount(5n)] };
      },
    });
    const sim = await port.simulate({ wire: new Uint8Array([1]), accounts: ['in', 'out'] });
    expect(asked).toEqual([10]);
    expect(sim.slot).toBe(11n);
    expect(sim.accounts.in?.before?.amount).toBe(100n);
    expect(sim.accounts.in?.after?.amount).toBe(40n);
    expect(sim.accounts.out?.before).toBeNull();
    expect(sim.accounts.out?.after?.amount).toBe(5n);
  });

  it('refuses an answer for another number of accounts', async () => {
    const port = createSolanaSimulationPort({
      before: async () => ({ slot: 1, accounts: [null] }),
      after: async () => ({ slot: 1, failed: false, accounts: [null] }),
    });
    await expect(port.simulate({ wire: new Uint8Array([1]), accounts: ['a', 'b'] })).rejects.toThrow();
  });
});
