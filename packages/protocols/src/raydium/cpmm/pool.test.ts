import { describe, expect, it } from 'vitest';
import { raydiumCpmm } from '../../../tests/index.ts';
import { raydiumPrograms } from '../deployments.ts';
import { decodeCpmmConfig, decodeCpmmPool, tokenAccountAmount } from './pool.ts';

const program = raydiumPrograms[0].address;
const e = raydiumCpmm.expected;

describe('decodeCpmmPool and decodeCpmmConfig', () => {
  it('read a real pool and its config to the values read by hand', () => {
    const pool = decodeCpmmPool(raydiumCpmm.pool, program);
    if (!pool.ok) throw new Error(pool.error.message);
    expect(pool.value).toEqual({
      ...e.pool,
      lpSupply: BigInt(e.pool.lpSupply),
      protocolFees0: BigInt(e.pool.protocolFees0),
      protocolFees1: BigInt(e.pool.protocolFees1),
      fundFees0: BigInt(e.pool.fundFees0),
      fundFees1: BigInt(e.pool.fundFees1),
      openTime: BigInt(e.pool.openTime),
      creatorFees0: BigInt(e.pool.creatorFees0),
      creatorFees1: BigInt(e.pool.creatorFees1),
    });
    const config = decodeCpmmConfig(raydiumCpmm.config, program);
    if (!config.ok) throw new Error(config.error.message);
    expect(config.value).toEqual({
      disableCreatePool: e.config.disableCreatePool,
      tradeFeeRate: BigInt(e.config.tradeFeeRate),
      protocolFeeRate: BigInt(e.config.protocolFeeRate),
      fundFeeRate: BigInt(e.config.fundFeeRate),
      creatorFeeRate: BigInt(e.config.creatorFeeRate),
    });
  });

  it('names the vaults the pool points at and reads their balances', () => {
    expect(tokenAccountAmount(raydiumCpmm.vault0, e.pool.token0Program)).toBe(BigInt(e.vault0Amount));
    expect(tokenAccountAmount(raydiumCpmm.vault1, e.pool.token1Program)).toBe(BigInt(e.vault1Amount));
  });

  it('refuses a vault with another owner, a non-classic length or a state other than initialized', () => {
    const vault = raydiumCpmm.vault0;
    const tokenProgram = e.pool.token0Program;
    for (const owner of ['x', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'])
      expect(tokenAccountAmount({ ...vault, owner }, tokenProgram)).toBeUndefined();
    for (const length of [0, 72, 108, 164, 166, 200]) {
      const data = new Uint8Array(length);
      data.set(vault.data.subarray(0, length));
      expect(tokenAccountAmount({ ...vault, data }, tokenProgram)).toBeUndefined();
    }
    for (const state of [0, 2, 3, 255]) {
      const data = new Uint8Array(vault.data);
      data[108] = state;
      expect(tokenAccountAmount({ ...vault, data }, tokenProgram)).toBeUndefined();
    }
  });

  it('refuse another owner, another account type and any other length', () => {
    expect(decodeCpmmPool({ ...raydiumCpmm.pool, owner: 'x' }, program)).toMatchObject({
      error: { reason: 'wrong-owner' },
    });
    expect(decodeCpmmPool(raydiumCpmm.config, program)).toMatchObject({ error: { reason: 'unknown-account' } });
    expect(decodeCpmmPool({ owner: program, data: raydiumCpmm.pool.data.subarray(0, 600) }, program)).toMatchObject({
      error: { reason: 'malformed-data' },
    });
    expect(decodeCpmmConfig(raydiumCpmm.pool, program)).toMatchObject({ error: { reason: 'unknown-account' } });
    const flagged = new Uint8Array(raydiumCpmm.pool.data);
    flagged[389] = 3;
    expect(decodeCpmmPool({ owner: program, data: flagged }, program)).toMatchObject({
      error: { reason: 'malformed-data' },
    });
  });
});
