import {
  type Abi,
  type AbiEvent,
  decodeFunctionResult,
  encodeFunctionData,
  encodeFunctionResult,
  type Hex,
  parseAbi,
  toEventSelector,
} from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import { parsePoolCreated } from '../families/tick/pool-created.ts';
import {
  MAX_SQRT_PRICE,
  MAX_TICK,
  MIN_SQRT_PRICE,
  MIN_TICK,
  sqrtPriceToTick,
  tickToSqrtPrice,
} from '../families/tick/sqrt-price.ts';
import factory from './abi/v3-factory.json' with { type: 'json' };
import pool from './abi/v3-pool.json' with { type: 'json' };
import positionManager from './abi/v3-position-manager.json' with { type: 'json' };

const swapEvent = (pool as Abi).find((item): item is AbiEvent => item.type === 'event' && item.name === 'Swap');
if (!swapEvent) throw new TypeError('The v3 pool ABI has no Swap event');

export const v3 = {
  name: 'v3',
  family: 'tick',
  abi: { factory: factory as Abi, pool: pool as Abi, positionManager: positionManager as Abi },
  /** topic0 of the pool's events a reader asks logs by. */
  topics: { swap: toEventSelector(swapEvent) },
  decode: {
    factory: createEvmDecoder(factory as Abi),
    pool: createEvmDecoder(pool as Abi),
    /** Events of the position manager: `Transfer` of the position token, `IncreaseLiquidity`, `DecreaseLiquidity`, `Collect`. */
    positionManager: createEvmDecoder(positionManager as Abi),
  },
  /** The arguments of `PoolCreated`, checked once; anything else is a defect and throws. */
  parse: { poolCreated: parsePoolCreated },
} as const;

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
const poolAbi = v3.abi.pool;
const tickSchema = z.int().min(MIN_TICK).max(MAX_TICK);
const sqrtPriceSchema = z
  .bigint()
  .min(MIN_SQRT_PRICE)
  .max(MAX_SQRT_PRICE - 1n);

/** The pool and its two tokens, as the registry holds them. */
export type V3Pool = { readonly pool: Hex; readonly token0: Hex; readonly token1: Hex };

/** One call of a Multicall. */
export type ReadCall = { readonly target: Hex; readonly callData: Hex };

/** What a read of one field group needs: the calls, and how their answers become exact decimal text by field name. */
export type ReadPlan = {
  readonly calls: readonly ReadCall[];
  /** Throws on an answer that does not decode; the caller fails that member alone. */
  readonly decode: (answers: readonly Hex[]) => Record<string, string>;
};

const call = (target: Hex, abi: Abi, functionName: string, args: readonly unknown[] = []): ReadCall => ({
  target,
  callData: encodeFunctionData({ abi, functionName, args }),
});
const decodeResult = (abi: Abi, functionName: string, data: Hex): unknown => {
  const result = decodeFunctionResult({ abi, functionName, data });
  if (encodeFunctionResult({ abi, functionName, result }) !== data.toLowerCase())
    throw new TypeError(`Return data of ${functionName} is not canonical`);
  return result;
};
const uint = (abi: Abi, functionName: string, data: Hex): bigint => decodeResult(abi, functionName, data) as bigint;
const readPlan = (calls: readonly ReadCall[], decode: ReadPlan['decode']): ReadPlan => ({
  calls,
  decode: (answers) => {
    if (answers.length !== calls.length) throw new TypeError('Answer count does not match call count');
    return decode(answers);
  },
});

/**
 * The reads of a v3 pool by field group, or undefined for a group this variant cannot read in one call (`depth` needs
 * the tick bitmap). Field names match `market.pool_state` where a column exists.
 */
export function v3ReadPlan(group: string, { pool, token0, token1 }: V3Pool): ReadPlan | undefined {
  switch (group) {
    case 'active-liquidity':
      return readPlan([call(pool, poolAbi, 'slot0'), call(pool, poolAbi, 'liquidity')], ([slot0, liquidity]) => {
        const [sqrtPrice, tick] = decodeResult(poolAbi, 'slot0', slot0 as Hex) as readonly [bigint, number];
        sqrtPriceSchema.parse(sqrtPrice);
        tickSchema.parse(tick);
        const priceTick = sqrtPriceToTick(sqrtPrice);
        // A downward crossing can leave the pool tick one below the exact price boundary.
        if (tick !== priceTick && !(tick === priceTick - 1 && sqrtPrice === tickToSqrtPrice(priceTick)))
          throw new RangeError('Sqrt price and tick do not match');
        return {
          sqrt_price: sqrtPrice.toString(),
          tick: tick.toString(),
          liquidity: uint(poolAbi, 'liquidity', liquidity as Hex).toString(),
        };
      });
    case 'balances':
      return readPlan(
        [call(token0, erc20, 'balanceOf', [pool]), call(token1, erc20, 'balanceOf', [pool])],
        ([a, b]) => ({
          reserve0: uint(erc20, 'balanceOf', a as Hex).toString(),
          reserve1: uint(erc20, 'balanceOf', b as Hex).toString(),
        }),
      );
    case 'fee-growth':
      return readPlan(
        [call(pool, poolAbi, 'feeGrowthGlobal0X128'), call(pool, poolAbi, 'feeGrowthGlobal1X128')],
        ([a, b]) => ({
          fee_growth_global0: uint(poolAbi, 'feeGrowthGlobal0X128', a as Hex).toString(),
          fee_growth_global1: uint(poolAbi, 'feeGrowthGlobal1X128', b as Hex).toString(),
        }),
      );
    default:
      return undefined;
  }
}
