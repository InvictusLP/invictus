import { describe, expect, it } from 'vitest';
import { meteoraDammPools } from '../../../tests/index.ts';
import { dammV2Program } from '../deployments.ts';
import { decodeDammPool } from './pool.ts';

const program = dammV2Program.address;

describe('decodeDammPool', () => {
  it.each(meteoraDammPools.accounts)('reads every field of the real pool $key as the bytes hold it', (account) => {
    const result = decodeDammPool(account, program);
    if (!result.ok) throw new Error('did not decode');
    const e = account.expected;
    const { pool } = result;
    expect(pool.tokenAMint).toBe(e.tokenAMint);
    expect(pool.tokenBMint).toBe(e.tokenBMint);
    expect(pool.tokenAVault).toBe(e.tokenAVault);
    expect(pool.tokenBVault).toBe(e.tokenBVault);
    expect(pool.liquidity).toBe(BigInt(e.liquidity));
    expect(pool.permanentLockLiquidity).toBe(BigInt(e.permanentLockLiquidity));
    expect([pool.sqrtMinPrice, pool.sqrtMaxPrice, pool.sqrtPrice]).toEqual(
      [e.sqrtMinPrice, e.sqrtMaxPrice, e.sqrtPrice].map(BigInt),
    );
    expect(pool.activationPoint).toBe(BigInt(e.activationPoint));
    expect([pool.activationType, pool.poolStatus, pool.tokenAFlag, pool.tokenBFlag]).toEqual([
      e.activationType,
      e.poolStatus,
      e.tokenAFlag,
      e.tokenBFlag,
    ]);
    expect([pool.collectFeeMode, pool.poolType, pool.feeVersion, pool.layoutVersion]).toEqual([
      e.collectFeeMode,
      e.poolType,
      e.feeVersion,
      e.layoutVersion,
    ]);
    expect([pool.tokenAAmount, pool.tokenBAmount, pool.protocolAFee, pool.protocolBFee]).toEqual(
      [e.tokenAAmount, e.tokenBAmount, e.protocolAFee, e.protocolBFee].map(BigInt),
    );
    expect(pool.fee).toEqual({
      cliffFeeNumerator: BigInt(e.cliffFeeNumerator),
      baseFeeMode: e.baseFeeMode,
      numberOfPeriod: e.numberOfPeriod,
      periodFrequency: BigInt(e.periodFrequency),
      reductionFactor: BigInt(e.reductionFactor),
      protocolFeePercent: e.protocolFeePercent,
      referralFeePercent: e.referralFeePercent,
      compoundingFeeBps: e.compoundingFeeBps,
      dynamicFee: e.dynamicFeeInitialized !== 0,
    });
  });

  it('refuses the wrong owner, the wrong account and the wrong length', () => {
    const [first] = meteoraDammPools.accounts;
    if (first === undefined) throw new Error('fixture is empty');
    expect(decodeDammPool({ ...first, owner: 'x' }, program)).toMatchObject({ error: { reason: 'wrong-owner' } });
    expect(decodeDammPool({ ...first, data: new Uint8Array(1112) }, program)).toMatchObject({
      error: { reason: 'unknown-account' },
    });
    expect(decodeDammPool({ ...first, data: first.data.subarray(0, 1000) }, program)).toMatchObject({
      error: { reason: 'malformed-data' },
    });
  });
});
