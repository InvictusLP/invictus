import type { SolanaAccount } from '@invictus/chains';
import type { DB } from '@invictus/db';
import { meteora, raydium } from '@invictus/protocols';
import type { Insertable } from 'kysely';

type Row = Insertable<DB['market.pool_state']>;

type StateFailure = 'unknown-program' | 'undecodable' | 'unsupported' | 'vaults-missing' | 'vaults-inconsistent';

export type StateResult = Readonly<{ ok: true; row: Row }> | Readonly<{ ok: false; reason: StateFailure }>;

/** What `poolState` reads: the pool account, and for a constant-product pool its two vaults' accounts. */
export type PoolRead = Readonly<{
  poolId: bigint;
  /** The slot the accounts were read at: it is the row's block number and its revision. */
  slot: number;
  /** When they were read: `getMultipleAccounts` does not return the slot's time. */
  observedAt: Date;
  pool: SolanaAccount;
  vaults?: readonly [SolanaAccount | null, SolanaAccount | null];
  /** A constant-product pool's trade and creator fee rates (parts per million), from its config account. */
  rates?: Readonly<{ tradeFeeRate: bigint; creatorFeeRate: bigint }>;
  /** A concentrated Raydium pool's trade fee rate (parts per million), from its config account. */
  tradeFeeRate?: bigint;
}>;

const program = (variant: 'cpmm' | 'clmm') =>
  (raydium.raydiumPrograms.find((entry) => entry.variant === variant) as { address: string }).address;

/** A concentrated pool keeps Q96 square-root prices like the other tick pools: Q64.64 shifted left 32 bits, exact. */
const Q64_TO_Q96 = 32n;

/** `collectFeeMode` of a DAMM v2 pool that compounds its fees into a constant-product curve. */
const COMPOUNDING = 2;

/**
 * The latest state of one Solana pool as a `market.pool_state` row, or why it cannot be one. The columns a protocol has
 * no figure for stay null, and what has no column goes in `extra`; nothing is filled with a placeholder.
 */
export function poolState(read: PoolRead): StateResult {
  const { pool, slot } = read;
  const base = {
    pool_id: read.poolId,
    block_number: BigInt(slot),
    block_time: read.observedAt,
    revision: BigInt(slot),
  } as const;
  if (pool.owner === meteora.dlmmProgram.address) {
    const decoded = meteora.decodeLbPair(pool, meteora.dlmmProgram.address);
    if (!decoded.ok) return { ok: false, reason: 'undecodable' };
    const { activeId, binStep } = decoded.pair;
    return { ok: true, row: { ...base, active_bin_id: activeId, extra: { binStep } } };
  }
  if (pool.owner === meteora.dammV2Program.address) {
    const decoded = meteora.decodeDammPool(pool, meteora.dammV2Program.address);
    if (!decoded.ok) return { ok: false, reason: 'undecodable' };
    const { collectFeeMode } = decoded.pool;
    if (collectFeeMode !== 0 && collectFeeMode !== 1 && collectFeeMode !== COMPOUNDING) {
      return { ok: false, reason: 'undecodable' };
    }
    // A compounding pool is constant product with no price range: its square-root price is not its state.
    if (collectFeeMode === COMPOUNDING) return { ok: false, reason: 'unsupported' };
    const { sqrtPrice, liquidity, fee } = decoded.pool;
    const d = decoded.pool;
    // What a quote needs beside the price and the liquidity: the range, the activation, the flags and the base fee.
    return {
      ok: true,
      row: {
        ...base,
        sqrt_price: sqrtPrice << Q64_TO_Q96,
        liquidity,
        ...(fee.cliffFeeNumerator <= 1_000_000_000n && { fee_ppb: fee.cliffFeeNumerator }),
        extra: {
          sqrtMinPrice: d.sqrtMinPrice.toString(),
          sqrtMaxPrice: d.sqrtMaxPrice.toString(),
          activationPoint: d.activationPoint.toString(),
          activationType: d.activationType,
          poolStatus: d.poolStatus,
          tokenAFlag: d.tokenAFlag,
          tokenBFlag: d.tokenBFlag,
          collectFeeMode: d.collectFeeMode,
          feeVersion: d.feeVersion,
          dynamicFee: fee.dynamicFee,
          numberOfPeriod: fee.numberOfPeriod,
          protocolFeePercent: fee.protocolFeePercent,
        },
      },
    };
  }
  if (pool.owner === program('clmm')) {
    const decoded = raydium.decodeClmmPool(pool, program('clmm'));
    if (!decoded.ok) return { ok: false, reason: 'undecodable' };
    const { sqrtPriceX64, tickCurrent, liquidity, status, openTime, feeOn, hasDynamicFee, tickSpacing } = decoded.pool;
    return {
      ok: true,
      row: {
        ...base,
        sqrt_price: sqrtPriceX64 << Q64_TO_Q96,
        tick: tickCurrent,
        liquidity,
        // What a quote needs besides the price and the liquidity; without the config's rate there is no fee, no quote.
        ...(read.tradeFeeRate !== undefined && { fee_ppb: read.tradeFeeRate * 1_000n }),
        extra: { status, openTime: openTime.toString(), feeOn, hasDynamicFee, tickSpacing },
      },
    };
  }
  if (pool.owner === program('cpmm')) {
    const decoded = raydium.decodeCpmmPool(pool, program('cpmm'));
    if (!decoded.ok) return { ok: false, reason: 'undecodable' };
    const [vault0, vault1] = read.vaults ?? [null, null];
    const amount0 = vault0 === null ? undefined : raydium.tokenAccountAmount(vault0, decoded.value.token0Program);
    const amount1 = vault1 === null ? undefined : raydium.tokenAccountAmount(vault1, decoded.value.token1Program);
    if (amount0 === undefined || amount1 === undefined) return { ok: false, reason: 'vaults-missing' };
    const p = decoded.value;
    const held0 = p.protocolFees0 + p.fundFees0 + p.creatorFees0;
    const held1 = p.protocolFees1 + p.fundFees1 + p.creatorFees1;
    if (amount0 < held0 || amount1 < held1) return { ok: false, reason: 'vaults-inconsistent' };
    // What a quote needs besides the reserves; without the config's rates there is no fee, and no quote.
    const { rates } = read;
    return {
      ok: true,
      row: {
        ...base,
        reserve0: amount0 - held0,
        reserve1: amount1 - held1,
        ...(rates && { fee_ppb: rates.tradeFeeRate * 1_000n }),
        extra: {
          status: p.status,
          openTime: p.openTime.toString(),
          token0Program: p.token0Program,
          token1Program: p.token1Program,
          ...(rates && {
            creatorFeeRate: rates.creatorFeeRate.toString(),
            enableCreatorFee: p.enableCreatorFee,
            creatorFeeOn: p.creatorFeeOn,
          }),
        },
      },
    };
  }
  return { ok: false, reason: 'unknown-program' };
}
