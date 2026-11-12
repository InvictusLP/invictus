import { type Address, decodeAbiParameters, parseAbiParameters, toFunctionSelector, type Hex as ViemHex } from 'viem';
import type { Hex } from './call.ts';
import type { ContractEntry, LeafEntry } from './registry.ts';

/**
 * What a single-pool swap asks for. Amounts are base units; `recipient` is who the router pays. `exact-in` spends
 * `amount` of `tokenIn` and takes at least `bound` of `tokenOut`; `exact-out` takes `amount` of `tokenOut` and spends at
 * most `bound` of `tokenIn`.
 */
export type SwapCall = Readonly<{
  name: 'exactInputSingle' | 'exactOutputSingle';
  mode: 'exact-in' | 'exact-out';
  tokenIn: Address;
  tokenOut: Address;
  /** The pool's fee in parts per million. */
  fee: number;
  recipient: Address;
  deadline: bigint;
  amount: bigint;
  bound: bigint;
  /** Zero lifts the limit; a limit may stop the swap short of its amount. */
  sqrtPriceLimitX96: bigint;
}>;

// The field order of `ExactInputSingleParams` and `ExactOutputSingleParams` of the Uniswap v3 periphery SwapRouter, as
// its documentation lists them (with a `deadline`). The SwapRouter02 shape, which has none, is not decoded.
const EXACT_IN = parseAbiParameters(
  '(address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params',
);
const EXACT_OUT = parseAbiParameters(
  '(address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params',
);

const body = (data: Hex) => `0x${data.slice(10)}` as ViemHex;
const select = (signature: string) => toFunctionSelector(signature) as Hex;
const leaf = (name: SwapCall['name'], decode: (data: Hex) => SwapCall): LeafEntry => ({ kind: 'leaf', name, decode });

/** The entry of a Uniswap v3 style swap router: `exactInputSingle` and `exactOutputSingle`, nothing else. */
export function swapRouter(chain: string, address: Hex, name: string): ContractEntry {
  return {
    chain,
    address,
    name,
    selectors: {
      [select('exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))')]: leaf(
        'exactInputSingle',
        (data) => {
          const [p] = decodeAbiParameters(EXACT_IN, body(data));
          return {
            name: 'exactInputSingle',
            mode: 'exact-in',
            tokenIn: p.tokenIn,
            tokenOut: p.tokenOut,
            fee: p.fee,
            recipient: p.recipient,
            deadline: p.deadline,
            amount: p.amountIn,
            bound: p.amountOutMinimum,
            sqrtPriceLimitX96: p.sqrtPriceLimitX96,
          };
        },
      ),
      [select('exactOutputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))')]: leaf(
        'exactOutputSingle',
        (data) => {
          const [p] = decodeAbiParameters(EXACT_OUT, body(data));
          return {
            name: 'exactOutputSingle',
            mode: 'exact-out',
            tokenIn: p.tokenIn,
            tokenOut: p.tokenOut,
            fee: p.fee,
            recipient: p.recipient,
            deadline: p.deadline,
            amount: p.amountOut,
            bound: p.amountInMaximum,
            sqrtPriceLimitX96: p.sqrtPriceLimitX96,
          };
        },
      ),
    },
  };
}
