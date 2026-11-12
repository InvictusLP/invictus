import { encodeFunctionData, getAddress, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import type { Call, Hex } from '../decode/call.ts';
import { erc20 } from '../decode/erc20.ts';
import { createRegistry } from '../decode/registry.ts';
import { swapRouter } from '../decode/swap-router.ts';
import { decodeCalls } from '../decode/tree.ts';
import { checkBounds } from '../simulate/bounds.ts';
import { type SwapRole, swapBounds, swapIntent } from './swap.ts';

const CHAIN = 'eip155:8453';
const ROUTER = '0x00000000000000000000000000000000000000a1' as Hex;
const WALLET = getAddress('0x7e57000000000000000000000000000000000c1c');
const OTHER = '0x00000000000000000000000000000000000000b2' as Hex;
const IN = '0x00000000000000000000000000000000000000c0' as Hex;
const OUT = '0x00000000000000000000000000000000000000c1' as Hex;

const abi = parseAbi([
  'struct In { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }',
  'struct Out { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 deadline; uint256 amountOut; uint256 amountInMaximum; uint160 sqrtPriceLimitX96; }',
  'function exactInputSingle(In params) payable returns (uint256)',
  'function exactOutputSingle(Out params) payable returns (uint256)',
  'function approve(address spender, uint256 amount)',
]);

const exactIn = (recipient: Hex = WALLET, value = 0n): Call => ({
  to: ROUTER,
  value,
  data: encodeFunctionData({
    abi,
    functionName: 'exactInputSingle',
    args: [
      {
        tokenIn: IN,
        tokenOut: OUT,
        fee: 500,
        recipient,
        deadline: 99n,
        amountIn: 1000n,
        amountOutMinimum: 900n,
        sqrtPriceLimitX96: 0n,
      },
    ],
  }),
});
const exactOut = (): Call => ({
  to: ROUTER,
  value: 0n,
  data: encodeFunctionData({
    abi,
    functionName: 'exactOutputSingle',
    args: [
      {
        tokenIn: IN,
        tokenOut: OUT,
        fee: 500,
        recipient: WALLET,
        deadline: 99n,
        amountOut: 900n,
        amountInMaximum: 1100n,
        sqrtPriceLimitX96: 0n,
      },
    ],
  }),
});
const approve = (token: Hex, amount: bigint, spender: Hex = ROUTER): Call => ({
  to: token,
  value: 0n,
  data: encodeFunctionData({ abi, functionName: 'approve', args: [spender, amount] }),
});

const registry = createRegistry([
  swapRouter(CHAIN, ROUTER, 'router'),
  erc20(CHAIN, IN, 'in'),
  erc20(CHAIN, OUT, 'out'),
]);
const roleOf = (_chain: string, address: Hex): SwapRole | undefined =>
  address === ROUTER ? 'router' : address === IN || address === OUT ? 'token' : undefined;

const intent = (calls: readonly Call[], roles = roleOf) => {
  const decoded = decodeCalls(registry, CHAIN, calls);
  if (!decoded.ok) throw new Error(`not decoded: ${decoded.refusal.reason}`);
  return swapIntent(decoded.leaves, WALLET, roles);
};
const reason = (result: ReturnType<typeof intent>) => (result.ok ? 'ok' : result.refusal.reason);

describe('swapIntent', () => {
  it('reads an exact-in swap with the exact approval before it', () => {
    const result = intent([approve(IN, 1000n), exactIn()]);
    expect(result).toEqual({
      ok: true,
      steps: [
        {
          router: ROUTER,
          mode: 'exact-in',
          tokenIn: getAddress(IN),
          tokenOut: getAddress(OUT),
          fee: 500,
          deadline: 99n,
          amount: 1000n,
          bound: 900n,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
  });

  it('approves an exact-out swap for the most it may spend', () => {
    expect(reason(intent([approve(IN, 1100n), exactOut()]))).toBe('ok');
    expect(reason(intent([approve(IN, 900n), exactOut()]))).toBe('approval');
  });

  it('refuses a payee other than the wallet', () => {
    expect(reason(intent([approve(IN, 1000n), exactIn(OTHER)]))).toBe('payee');
  });

  it('refuses a swap with no approval, a looser or tighter one, another token or spender, and a spare one', () => {
    expect(reason(intent([exactIn()]))).toBe('approval');
    expect(reason(intent([approve(IN, 1001n), exactIn()]))).toBe('approval');
    expect(reason(intent([approve(IN, 999n), exactIn()]))).toBe('approval');
    expect(reason(intent([approve(OUT, 1000n), exactIn()]))).toBe('approval');
    expect(reason(intent([approve(IN, 1000n, OTHER), exactIn()]))).toBe('approval');
    expect(reason(intent([approve(IN, 1000n), approve(IN, 1000n), exactIn()]))).toBe('approval');
    expect(reason(intent([approve(IN, 1000n), exactIn(), approve(IN, 5n)]))).toBe('approval');
  });

  it('refuses native value, an empty set and a contract in the wrong role', () => {
    expect(reason(intent([approve(IN, 1000n), exactIn(WALLET, 1n)]))).toBe('native-value');
    expect(reason(swapIntent([], WALLET, roleOf))).toBe('unrecognised');
    expect(
      reason(intent([approve(IN, 1000n), exactIn()], (chain, a) => (a === ROUTER ? 'token' : roleOf(chain, a)))),
    ).toBe('unrecognised');
  });

  it('reads two swaps in a row, each with its own approval', () => {
    const result = intent([approve(IN, 1000n), exactIn(), approve(IN, 1100n), exactOut()]);
    expect(result.ok && result.steps.map((step) => step.mode)).toEqual(['exact-in', 'exact-out']);
  });
});

describe('swapBounds', () => {
  const steps = (calls: readonly Call[]) => {
    const result = intent(calls);
    if (!result.ok) throw new Error('refused');
    return result.steps;
  };
  const inAsset = IN.toLowerCase() as Hex;
  const outAsset = OUT.toLowerCase() as Hex;

  it('allows the most in the input and asks the least of the output', () => {
    expect(swapBounds(steps([approve(IN, 1000n), exactIn()]))).toEqual([
      { asset: inAsset, maxOut: 1000n, minIn: 0n },
      { asset: outAsset, maxOut: 0n, minIn: 900n },
    ]);
    expect(swapBounds(steps([approve(IN, 1100n), exactOut()]))).toEqual([
      { asset: inAsset, maxOut: 1100n, minIn: 0n },
      { asset: outAsset, maxOut: 0n, minIn: 900n },
    ]);
  });

  it('holds a simulation to them', () => {
    const bounds = swapBounds(steps([approve(IN, 1000n), exactIn()]));
    expect(
      checkBounds(bounds, [
        { asset: inAsset, delta: -1000n },
        { asset: outAsset, delta: 950n },
      ]),
    ).toBeUndefined();
    expect(
      checkBounds(bounds, [
        { asset: inAsset, delta: -1001n },
        { asset: outAsset, delta: 950n },
      ])?.reason,
    ).toBe('outflow-over-bound');
    expect(
      checkBounds(bounds, [
        { asset: inAsset, delta: -1000n },
        { asset: outAsset, delta: 899n },
      ])?.reason,
    ).toBe('inflow-under-bound');
  });
});
