import { meteoraDammPools, meteoraLbPair, raydiumClmmPool, raydiumCpmm } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { poolState } from './state.ts';

const observedAt = new Date('2026-11-08T00:00:00Z');
const read = { poolId: 7n, slot: 466_547_986, observedAt };
const account = (a: { owner: string; data: Uint8Array }) => ({ owner: a.owner, data: a.data, lamports: 0n });

describe('poolState', () => {
  it('keeps the Q96 square-root price of a Raydium CLMM pool, the Q64.64 one shifted exactly', () => {
    const result = poolState({ ...read, pool: account(raydiumClmmPool) });
    expect(result).toEqual({
      ok: true,
      row: {
        pool_id: 7n,
        block_number: 466_547_986n,
        block_time: observedAt,
        revision: 466_547_986n,
        sqrt_price: 23603756408603179042515976192n,
        tick: -24220,
        liquidity: 81535188521198n,
        extra: { status: 0, openTime: '1723037622', feeOn: 0, hasDynamicFee: false, tickSpacing: 1 },
      },
    });
  });

  it('keeps the active bin of a Meteora DLMM pool and its step, with no square-root price', () => {
    const result = poolState({ ...read, pool: account(meteoraLbPair) });
    if (!result.ok) throw new Error('did not decode');
    expect(result.row.active_bin_id).toBe(meteoraLbPair.expected.activeId);
    expect(result.row.extra).toEqual({ binStep: meteoraLbPair.expected.binStep });
    expect(result.row.sqrt_price).toBeUndefined();
  });

  it.each([0, 1])('keeps the Q96 square-root price and liquidity of a DAMM v2 pool in fee mode %s', (mode) => {
    const [first] = meteoraDammPools.accounts;
    if (first === undefined) throw new Error('no fixture');
    const data = first.data.slice();
    data[484] = mode;
    const result = poolState({ ...read, pool: { ...account(first), data } });
    if (!result.ok) throw new Error('did not decode');
    expect(result.row.sqrt_price).toBe(BigInt(first.expected.sqrtPrice) << 32n);
    expect(result.row.liquidity).toBe(BigInt(first.expected.liquidity));
    expect(result.row.tick).toBeUndefined();
  });

  it('keeps what a DAMM v2 quote needs: the base fee and the range, activation and flags', () => {
    const [first] = meteoraDammPools.accounts;
    if (first === undefined) throw new Error('no fixture');
    const result = poolState({ ...read, pool: account(first) });
    if (!result.ok) throw new Error('did not decode');
    expect(result.row.fee_ppb).toBeTypeOf('bigint');
    expect(result.row.extra).toMatchObject({
      poolStatus: 0,
      collectFeeMode: expect.any(Number),
      sqrtMinPrice: expect.stringMatching(/^[0-9]+$/),
      sqrtMaxPrice: expect.stringMatching(/^[0-9]+$/),
      dynamicFee: expect.any(Boolean),
    });
  });

  it('keeps what a CLMM quote needs: the trade fee as ppb, the status, the open time and the fee settings', () => {
    const result = poolState({ ...read, pool: account(raydiumClmmPool), tradeFeeRate: 2_500n });
    if (!result.ok) throw new Error('did not decode');
    expect(result.row.fee_ppb).toBe(2_500_000n);
    expect(result.row.extra).toMatchObject({
      status: 0,
      feeOn: 0,
      hasDynamicFee: false,
      tickSpacing: expect.any(Number),
    });
    expect(poolState({ ...read, pool: account(raydiumClmmPool) })).toMatchObject({
      ok: true,
      row: { extra: expect.anything() },
    });
    expect(poolState({ ...read, pool: account(raydiumClmmPool) })).not.toHaveProperty('row.fee_ppb');
  });

  it('refuses a compounding DAMM v2 pool', () => {
    const [first] = meteoraDammPools.accounts;
    if (first === undefined) throw new Error('no fixture');
    const compounding = first.data.slice();
    compounding[484] = 2;
    expect(poolState({ ...read, pool: { ...account(first), data: compounding } })).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });

  it('refuses every unknown DAMM v2 fee-mode byte without creating a row', () => {
    const [first] = meteoraDammPools.accounts;
    if (first === undefined) throw new Error('no fixture');
    const data = first.data.slice();
    for (let mode = 3; mode <= 255; mode++) {
      data[484] = mode;
      expect(poolState({ ...read, pool: { ...account(first), data } })).toEqual({
        ok: false,
        reason: 'undecodable',
      });
    }
  });

  it('keeps the reserves of a Raydium CPMM pool: the vaults less the fees the pool holds', () => {
    const result = poolState({
      ...read,
      pool: account(raydiumCpmm.pool),
      vaults: [account(raydiumCpmm.vault0), account(raydiumCpmm.vault1)],
    });
    if (!result.ok) throw new Error('did not decode');
    expect(result.row.reserve0).toBe(580_340_622_872n);
    expect(result.row.reserve1).toBe(182_414_286_928_206n);
  });

  it('keeps what a CPMM quote needs: the trade fee as ppb, the status, the open time and the token programs', () => {
    const result = poolState({
      ...read,
      pool: account(raydiumCpmm.pool),
      vaults: [account(raydiumCpmm.vault0), account(raydiumCpmm.vault1)],
      rates: { tradeFeeRate: 2_500n, creatorFeeRate: 0n },
    });
    if (!result.ok) throw new Error('did not decode');
    expect(result.row.fee_ppb).toBe(2_500_000n);
    expect(result.row.extra).toMatchObject({
      status: 0,
      enableCreatorFee: true,
      creatorFeeRate: '0',
      token0Program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    });
  });

  it('refuses a constant-product pool whose vaults are missing or too small for the held fees', () => {
    const pool = account(raydiumCpmm.pool);
    expect(poolState({ ...read, pool })).toEqual({ ok: false, reason: 'vaults-missing' });
    expect(poolState({ ...read, pool, vaults: [null, account(raydiumCpmm.vault1)] })).toEqual({
      ok: false,
      reason: 'vaults-missing',
    });
    const emptied = new Uint8Array(165);
    emptied[108] = 1; // initialized, holding nothing
    const empty = { ...account(raydiumCpmm.vault0), data: emptied };
    expect(poolState({ ...read, pool, vaults: [empty, empty] })).toEqual({ ok: false, reason: 'vaults-inconsistent' });
  });

  it('refuses an account of a program it does not know and a pool it cannot decode', () => {
    expect(
      poolState({ ...read, pool: { owner: '11111111111111111111111111111111', data: new Uint8Array(), lamports: 0n } }),
    ).toEqual({
      ok: false,
      reason: 'unknown-program',
    });
    expect(poolState({ ...read, pool: { ...account(raydiumClmmPool), data: new Uint8Array(10) } })).toEqual({
      ok: false,
      reason: 'undecodable',
    });
  });
});
