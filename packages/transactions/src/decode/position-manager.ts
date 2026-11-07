import { type Address, decodeAbiParameters, parseAbiParameters, toFunctionSelector, type Hex as ViemHex } from 'viem';
import type { Hex } from './call.ts';
import { MULTICALL_SELECTOR, selfMulticall } from './multicall.ts';
import type { ContractEntry, LeafEntry } from './registry.ts';

/**
 * How a position manager's `mint` names the pool's fee level: Uniswap v3 and Pancake v3 take the fee in parts per
 * million, Ramses v3 takes the tick spacing, and Slipstream takes the tick spacing and the pool's starting price.
 */
export type MintShape = 'fee' | 'spacing' | 'slipstream';

/** What a position manager's call asks for. Amounts are base units; `recipient` is who the manager pays. */
export type PositionCall =
  | Readonly<{
      name: 'mint';
      token0: Address;
      token1: Address;
      tickLower: number;
      tickUpper: number;
      amount0Desired: bigint;
      amount1Desired: bigint;
      amount0Min: bigint;
      amount1Min: bigint;
      recipient: Address;
      deadline: bigint;
      /** The pool's fee level: the fee in parts per million (Uniswap, Pancake) or the tick spacing (Ramses, Slipstream). */
      fee: number | null;
      tickSpacing: number | null;
      /** The pool's starting price, Slipstream only. */
      sqrtPriceX96: bigint | null;
    }>
  | Readonly<{
      name: 'increaseLiquidity';
      tokenId: bigint;
      amount0Desired: bigint;
      amount1Desired: bigint;
      amount0Min: bigint;
      amount1Min: bigint;
      deadline: bigint;
    }>
  | Readonly<{
      name: 'decreaseLiquidity';
      tokenId: bigint;
      liquidity: bigint;
      amount0Min: bigint;
      amount1Min: bigint;
      deadline: bigint;
    }>
  | Readonly<{ name: 'collect'; tokenId: bigint; recipient: Address; amount0Max: bigint; amount1Max: bigint }>
  | Readonly<{ name: 'burn'; tokenId: bigint }>;

const MINT_TAIL =
  'int24 tickLower, int24 tickUpper, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, address recipient, uint256 deadline';
const MINTS = {
  fee: {
    signature: 'mint((address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256))',
    params: parseAbiParameters(`(address token0, address token1, uint24 fee, ${MINT_TAIL}) params`),
  },
  spacing: {
    signature: 'mint((address,address,int24,int24,int24,uint256,uint256,uint256,uint256,address,uint256))',
    params: parseAbiParameters(`(address token0, address token1, int24 tickSpacing, ${MINT_TAIL}) params`),
  },
  slipstream: {
    signature: 'mint((address,address,int24,int24,int24,uint256,uint256,uint256,uint256,address,uint256,uint160))',
    params: parseAbiParameters(
      `(address token0, address token1, int24 tickSpacing, ${MINT_TAIL}, uint160 sqrtPriceX96) params`,
    ),
  },
} as const;

const INCREASE = parseAbiParameters(
  '(uint256 tokenId, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params',
);
const DECREASE = parseAbiParameters(
  '(uint256 tokenId, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params',
);
const COLLECT = parseAbiParameters(
  '(uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params',
);
const BURN = parseAbiParameters('uint256 tokenId');

const body = (data: Hex) => `0x${data.slice(10)}` as ViemHex;
const entry = (name: PositionCall['name'], decode: (data: Hex) => PositionCall): LeafEntry => ({
  kind: 'leaf',
  name,
  decode,
});
const select = (signature: string) => toFunctionSelector(signature) as Hex;

/**
 * The entry of a Uniswap v3 style position manager: `mint`, `increaseLiquidity`, `decreaseLiquidity`, `collect`, `burn`
 * and `multicall`, nothing else. `mint` differs between the families, so its shape is named. A leaf decodes to the
 * `PositionCall` that an intent check reads.
 */
export function positionManager(chain: string, address: Hex, name: string, mint: MintShape): ContractEntry {
  const { signature, params } = MINTS[mint];
  return {
    chain,
    address,
    name,
    selectors: {
      [select(signature)]: entry('mint', (data) => {
        const [call] = decodeAbiParameters(params, body(data));
        return {
          name: 'mint',
          token0: call.token0,
          token1: call.token1,
          tickLower: call.tickLower,
          tickUpper: call.tickUpper,
          amount0Desired: call.amount0Desired,
          amount1Desired: call.amount1Desired,
          amount0Min: call.amount0Min,
          amount1Min: call.amount1Min,
          recipient: call.recipient,
          deadline: call.deadline,
          fee: 'fee' in call ? call.fee : null,
          tickSpacing: 'tickSpacing' in call ? call.tickSpacing : null,
          sqrtPriceX96: 'sqrtPriceX96' in call ? call.sqrtPriceX96 : null,
        };
      }),
      [select('increaseLiquidity((uint256,uint256,uint256,uint256,uint256,uint256))')]: entry(
        'increaseLiquidity',
        (data) => {
          const [{ tokenId, amount0Desired, amount1Desired, amount0Min, amount1Min, deadline }] = decodeAbiParameters(
            INCREASE,
            body(data),
          );
          return {
            name: 'increaseLiquidity',
            tokenId,
            amount0Desired,
            amount1Desired,
            amount0Min,
            amount1Min,
            deadline,
          };
        },
      ),
      [select('decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))')]: entry('decreaseLiquidity', (data) => {
        const [{ tokenId, liquidity, amount0Min, amount1Min, deadline }] = decodeAbiParameters(DECREASE, body(data));
        return { name: 'decreaseLiquidity', tokenId, liquidity, amount0Min, amount1Min, deadline };
      }),
      [select('collect((uint256,address,uint128,uint128))')]: entry('collect', (data) => {
        const [{ tokenId, recipient, amount0Max, amount1Max }] = decodeAbiParameters(COLLECT, body(data));
        return { name: 'collect', tokenId, recipient, amount0Max, amount1Max };
      }),
      [select('burn(uint256)')]: entry('burn', (data) => ({
        name: 'burn',
        tokenId: decodeAbiParameters(BURN, body(data))[0],
      })),
      [MULTICALL_SELECTOR]: selfMulticall,
    },
  };
}
