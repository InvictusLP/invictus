import type { Abi } from 'viem';
import { createEvmDecoder } from '../decode/evm.ts';
import { v2 as uniswapV2 } from '../uniswap/v2.ts';
import pair from './abi/v2-pair.json' with { type: 'json' };

/**
 * Ramses v2: a Solidly pair, either stable (x³y + xy³ = k) or volatile (constant product), whose `fee()` is in parts per
 * million of the input and is read from the pair. Its factory emits Uniswap v2's `PairCreated` word for word (same
 * topic), so the factory is read through Uniswap v2's ABI and checks; the pair has its own ABI, whose `Swap` and `Sync`
 * are Uniswap v2's. Its quote is `ramsesAmountOut`.
 */
export const v2 = {
  name: 'v2',
  family: 'product',
  abi: { factory: uniswapV2.abi.factory, pair: pair as Abi },
  decode: { factory: uniswapV2.decode.factory, pair: createEvmDecoder(pair as Abi) },
  /** The arguments of `PairCreated`, checked once; anything else is a defect and throws. */
  parse: { pairCreated: uniswapV2.parse.pairCreated },
} as const;
