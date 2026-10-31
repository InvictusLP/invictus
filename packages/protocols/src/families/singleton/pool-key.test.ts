import { describe, expect, it } from 'vitest';
import { uniswapLogs } from '../../../tests/uniswap-logs.ts';
import { type PoolKey, poolKeyToId } from './pool-key.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

describe('poolKeyToId', () => {
  it('matches the id of the Ethereum ETH/USDC 0.05% pool', () => {
    const key: PoolKey = { currency0: ZERO, currency1: USDC, fee: 500, tickSpacing: 10, hooks: ZERO };
    expect(poolKeyToId(key)).toBe('0x21c67e77068de97969ba93d4aab21826d33ca12bb9f565d8496e8fda8a82ca27');
  });

  it('derives the id of every recorded Initialize event from its key', () => {
    const initialized = uniswapLogs.filter((recorded) => recorded.event === 'Initialize');
    expect(initialized).not.toHaveLength(0);
    for (const { args } of initialized)
      expect(
        poolKeyToId({
          currency0: args.currency0 as PoolKey['currency0'],
          currency1: args.currency1 as PoolKey['currency1'],
          fee: Number(args.fee),
          tickSpacing: Number(args.tickSpacing),
          hooks: args.hooks as PoolKey['hooks'],
        }),
      ).toBe(args.id);
  });

  it('changes with every field and ignores address case', () => {
    const key: PoolKey = { currency0: ZERO, currency1: USDC, fee: 500, tickSpacing: 10, hooks: ZERO };
    const ids = new Set([
      poolKeyToId(key),
      poolKeyToId({ ...key, fee: 3000 }),
      poolKeyToId({ ...key, tickSpacing: 60 }),
      poolKeyToId({ ...key, hooks: '0x0000000000000000000000000000000000000080' }),
    ]);
    expect(ids.size).toBe(4);
    expect(poolKeyToId({ ...key, currency1: USDC.toLowerCase() as `0x${string}` })).toBe(poolKeyToId(key));
  });

  it('refuses unordered or equal currencies and malformed addresses', () => {
    const key: PoolKey = { currency0: ZERO, currency1: USDC, fee: 500, tickSpacing: 10, hooks: ZERO };
    expect(() => poolKeyToId({ ...key, currency0: USDC, currency1: ZERO })).toThrow(RangeError);
    expect(() => poolKeyToId({ ...key, currency1: ZERO })).toThrow(RangeError);
    expect(() => poolKeyToId({ ...key, hooks: '0x12' as `0x${string}` })).toThrow(TypeError);
  });
});
