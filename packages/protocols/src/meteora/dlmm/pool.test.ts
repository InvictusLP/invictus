import { describe, expect, it } from 'vitest';
import { meteoraLbPair } from '../../../tests/index.ts';
import { dlmmProgram } from '../deployments.ts';
import { decodeLbPair } from './pool.ts';
import { binPrice, binPriceToPrice } from './price.ts';

const fixture = { ...meteoraLbPair, expected: meteoraLbPair.expected as Record<string, unknown> };
const bytes = () => new Uint8Array(fixture.data);
const account = () => ({ owner: fixture.owner, data: bytes() });

describe('decodeLbPair', () => {
  it('reads a real pool to the values read by hand', () => {
    const result = decodeLbPair(account(), dlmmProgram.address);
    if (!result.ok) throw new Error(result.error.message);
    const { pair } = result;
    const e = fixture.expected;
    expect(pair).toMatchObject({
      activeId: e.activeId,
      binStep: e.binStep,
      status: e.status,
      tokenXMint: e.tokenXMint,
      tokenYMint: e.tokenYMint,
      reserveX: e.reserveX,
      reserveY: e.reserveY,
      oracle: e.oracle,
      protocolFeeX: BigInt(e.protocolFeeX as string),
      protocolFeeY: BigInt(e.protocolFeeY as string),
      volatilityAccumulator: e.volatilityAccumulator,
      pairType: e.pairType,
      activationType: e.activationType,
      activationPoint: BigInt(e.activationPoint as string),
      hasRewards: e.hasRewards,
      tokenXProgramFlag: e.tokenXProgramFlag,
      tokenYProgramFlag: e.tokenYProgramFlag,
      volatilityReference: e.volatilityReference,
      indexReference: e.indexReference,
      lastUpdateTimestamp: BigInt(e.lastUpdateTimestamp as string),
    });
    expect(pair.parameters).toEqual({
      baseFactor: e.baseFactor,
      filterPeriod: e.filterPeriod,
      decayPeriod: e.decayPeriod,
      reductionFactor: e.reductionFactor,
      variableFeeControl: e.variableFeeControl,
      maxVolatilityAccumulator: e.maxVolatilityAccumulator,
      minBinId: e.minBinId,
      maxBinId: e.maxBinId,
      protocolShare: e.protocolShare,
      baseFeePowerFactor: e.baseFeePowerFactor,
      functionType: e.functionType,
      collectFeeMode: e.collectFeeMode,
    });
  });

  it('prices the real pool as SOL in USDC within a plausible band', () => {
    const result = decodeLbPair(account(), dlmmProgram.address);
    if (!result.ok) throw new Error(result.error.message);
    const raw = binPrice(result.pair.activeId, result.pair.binStep);
    if (raw === undefined) throw new Error('no price');
    const usd = binPriceToPrice(raw, 9, 6);
    const value = Number(usd.numerator) / Number(usd.denominator);
    expect(value).toBeGreaterThan(10);
    expect(value).toBeLessThan(2_000);
  });

  it('refuses another owner, another account type, and any length but the exact one', () => {
    expect(decodeLbPair({ ...account(), owner: 'SomeoneElse' }, dlmmProgram.address)).toMatchObject({
      ok: false,
      error: { reason: 'wrong-owner' },
    });
    const other = bytes();
    other[0] = 0;
    expect(decodeLbPair({ owner: fixture.owner, data: other }, dlmmProgram.address)).toMatchObject({
      ok: false,
      error: { reason: 'unknown-account' },
    });
    expect(decodeLbPair({ owner: fixture.owner, data: bytes().subarray(0, 903) }, dlmmProgram.address)).toMatchObject({
      ok: false,
      error: { reason: 'malformed-data' },
    });
    expect(decodeLbPair({ owner: fixture.owner, data: new Uint8Array(3) }, dlmmProgram.address)).toMatchObject({
      ok: false,
      error: { reason: 'unknown-account' },
    });
  });
});
