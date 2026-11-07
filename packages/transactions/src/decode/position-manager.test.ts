import { encodeFunctionData, getAddress, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import type { Call, Hex } from './call.ts';
import { type MintShape, positionManager } from './position-manager.ts';
import { createRegistry } from './registry.ts';
import { decodeCalls } from './tree.ts';

const CHAIN = 'eip155:8453';
const MANAGER = '0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1' as Hex;
const WALLET = '0x7e57000000000000000000000000000000000c1c';
const TOKEN0 = '0x4200000000000000000000000000000000000006';
const TOKEN1 = '0x00000000000000000000000000000000000000c1';

const TAIL =
  'int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline';
const ABIS = {
  fee: parseAbi([
    `struct Mint { address token0; address token1; uint24 fee; ${TAIL}; }`,
    'function mint(Mint params) payable',
  ]),
  spacing: parseAbi([
    `struct Mint { address token0; address token1; int24 tickSpacing; ${TAIL}; }`,
    'function mint(Mint params) payable',
  ]),
  slipstream: parseAbi([
    `struct Mint { address token0; address token1; int24 tickSpacing; ${TAIL}; uint160 sqrtPriceX96; }`,
    'function mint(Mint params) payable',
  ]),
} as const;

const mintCall = (shape: MintShape): Call => {
  const level = shape === 'fee' ? 3000 : 60;
  const base = {
    token0: TOKEN0 as Hex,
    token1: TOKEN1 as Hex,
    tickLower: -120,
    tickUpper: 180,
    amount0Desired: 10n ** 18n,
    amount1Desired: 2_000_000n,
    amount0Min: 9n * 10n ** 17n,
    amount1Min: 1_900_000n,
    recipient: WALLET as Hex,
    deadline: 1_900_000_000n,
  };
  const data =
    shape === 'fee'
      ? encodeFunctionData({ abi: ABIS.fee, functionName: 'mint', args: [{ ...base, fee: level }] })
      : shape === 'spacing'
        ? encodeFunctionData({ abi: ABIS.spacing, functionName: 'mint', args: [{ ...base, tickSpacing: level }] })
        : encodeFunctionData({
            abi: ABIS.slipstream,
            functionName: 'mint',
            args: [{ ...base, tickSpacing: level, sqrtPriceX96: 1n << 96n }],
          });
  return { to: MANAGER, data, value: 0n };
};

describe('positionManager', () => {
  it('lists the five position functions by their deployed selectors', () => {
    // The selectors Uniswap's and Pancake's v3 position managers answer to.
    const { selectors } = positionManager(CHAIN, MANAGER, 'npm', 'fee');
    expect(Object.keys(selectors).sort()).toEqual(
      ['0x88316456', '0x219f5d17', '0x0c49ccbe', '0xfc6f7865', '0x42966c68', '0xac9650d8'].sort(),
    );
  });

  it.each(['fee', 'spacing', 'slipstream'] as const)('decodes a %s mint to its amounts, range and payee', (shape) => {
    const registry = createRegistry([positionManager(CHAIN, MANAGER, 'npm', shape)]);
    expect(decodeCalls(registry, CHAIN, [mintCall(shape)])).toEqual({
      ok: true,
      leaves: [
        {
          chain: CHAIN,
          to: MANAGER.toLowerCase(),
          selector: mintCall(shape).data.slice(0, 10),
          name: 'mint',
          args: {
            name: 'mint',
            token0: getAddress(TOKEN0),
            token1: getAddress(TOKEN1),
            tickLower: -120,
            tickUpper: 180,
            amount0Desired: 10n ** 18n,
            amount1Desired: 2_000_000n,
            amount0Min: 9n * 10n ** 17n,
            amount1Min: 1_900_000n,
            recipient: getAddress(WALLET),
            deadline: 1_900_000_000n,
            fee: shape === 'fee' ? 3000 : null,
            tickSpacing: shape === 'fee' ? null : 60,
            sqrtPriceX96: shape === 'slipstream' ? 1n << 96n : null,
          },
          value: 0n,
          path: [0],
        },
      ],
    });
  });

  it('refuses a mint of another shape, whose selector the manager does not list', () => {
    const registry = createRegistry([positionManager(CHAIN, MANAGER, 'npm', 'fee')]);
    expect(decodeCalls(registry, CHAIN, [mintCall('spacing')])).toEqual({
      ok: false,
      refusal: { reason: 'unknown-selector', path: [0] },
    });
  });
});
