import { decodeFunctionData, encodeAbiParameters, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, MIN_TICK, tickToSqrtPrice } from '../families/tick/sqrt-price.ts';
import { v3, v3ReadPlan } from './v3.ts';

const pool = `0x${'11'.repeat(20)}` as Hex;
const token0 = `0x${'22'.repeat(20)}` as Hex;
const token1 = `0x${'33'.repeat(20)}` as Hex;
const target = { pool, token0, token1 };
const word = (value: bigint) => encodeAbiParameters([{ type: 'uint256' }], [value]);
const slot0 = (tick: number, sqrtPrice = 1n << 96n): Hex =>
  encodeAbiParameters(
    [
      { type: 'uint160' },
      { type: 'int24' },
      { type: 'uint16' },
      { type: 'uint16' },
      { type: 'uint16' },
      { type: 'uint8' },
      { type: 'bool' },
    ],
    [sqrtPrice, tick, 1, 1, 1, 0, true],
  );
const replaceWord = (data: Hex, index: number, replacement: Hex): Hex =>
  `${data.slice(0, 2 + index * 64)}${replacement.slice(2)}${data.slice(2 + (index + 1) * 64)}` as Hex;

describe('v3ReadPlan', () => {
  it('reads price, tick and liquidity from the pool', () => {
    const plan = v3ReadPlan('active-liquidity', target);
    expect(plan?.calls.map((c) => c.target)).toEqual([pool, pool]);
    expect(plan?.decode([slot0(0, 79228162514264337593543950336n), word(123456789012345678901234567890n)])).toEqual({
      sqrt_price: '79228162514264337593543950336',
      tick: '0',
      liquidity: '123456789012345678901234567890',
    });
  });

  it('reads each token balance of the pool from the token', () => {
    const plan = v3ReadPlan('balances', target);
    expect(plan?.calls.map((c) => c.target)).toEqual([token0, token1]);
    // balanceOf(address) selector 0x70a08231 and the pool as the argument.
    for (const c of plan?.calls ?? []) {
      expect(c.callData.startsWith('0x70a08231')).toBe(true);
      expect(c.callData.endsWith('11'.repeat(20))).toBe(true);
    }
    expect(plan?.decode([word(5n), word(2n ** 255n)])).toEqual({ reserve0: '5', reserve1: (2n ** 255n).toString() });
  });

  it('reads the global fee growth', () => {
    const plan = v3ReadPlan('fee-growth', target);
    expect(plan?.calls).toHaveLength(2);
    expect(
      decodeFunctionData({
        abi: [
          {
            type: 'function',
            name: 'feeGrowthGlobal0X128',
            inputs: [],
            outputs: [{ type: 'uint256' }],
            stateMutability: 'view',
          },
        ],
        data: plan?.calls[0]?.callData as Hex,
      }).functionName,
    ).toBe('feeGrowthGlobal0X128');
    expect(plan?.decode([word(1n), word(2n)])).toEqual({ fee_growth_global0: '1', fee_growth_global1: '2' });
  });

  it('accepts the attainable tick bounds and rejects ticks outside them', () => {
    const plan = v3ReadPlan('active-liquidity', target);
    for (const [tick, price] of [
      [MIN_TICK, MIN_SQRT_PRICE],
      [MAX_TICK - 1, MAX_SQRT_PRICE - 1n],
    ] as const) {
      expect(plan?.decode([slot0(tick, price), word(1n)]).tick).toBe(tick.toString());
    }
    for (const tick of [MIN_TICK - 1, MAX_TICK, MAX_TICK + 1]) {
      expect(() => plan?.decode([slot0(tick), word(1n)])).toThrow();
    }
  });

  it('accepts both sqrt price bounds and rejects prices outside them', () => {
    const plan = v3ReadPlan('active-liquidity', target);
    for (const [tick, price] of [
      [MIN_TICK, MIN_SQRT_PRICE],
      [MAX_TICK - 1, MAX_SQRT_PRICE - 1n],
    ] as const) {
      expect(plan?.decode([slot0(tick, price), word(1n)]).sqrt_price).toBe(price.toString());
    }
    for (const price of [0n, MIN_SQRT_PRICE - 1n, MAX_SQRT_PRICE]) {
      expect(() => plan?.decode([slot0(0, price), word(1n)])).toThrow();
    }
  });

  it('rejects noncanonical slot0 words and trailing data', () => {
    const plan = v3ReadPlan('active-liquidity', target);
    const valid = slot0(0);
    expect(plan?.decode([valid, word(1n)]).sqrt_price).toBe((1n << 96n).toString());
    for (const invalid of [
      replaceWord(valid, 0, word(1n << 160n)),
      replaceWord(valid, 1, word(1n << 24n)),
      replaceWord(valid, 2, word(1n << 16n)),
      replaceWord(valid, 5, word(1n << 8n)),
      replaceWord(valid, 6, word(2n)),
      `${valid}00` as Hex,
      valid.slice(0, -2) as Hex,
    ]) {
      expect(() => plan?.decode([invalid, word(1n)])).toThrow();
    }
    expect(plan?.decode([valid.toUpperCase().replace('0X', '0x') as Hex, word(1n)]).tick).toBe('0');
  });

  it('requires exactly one answer for each call before decoding', () => {
    for (const group of ['active-liquidity', 'balances', 'fee-growth']) {
      const plan = v3ReadPlan(group, target);
      if (!plan) throw new Error(`Missing plan for ${group}`);
      for (const answers of [[], ['0x'], ['0x', '0x', '0x']] as Hex[][]) {
        expect(() => plan.decode(answers)).toThrow('Answer count does not match call count');
      }
    }
  });

  it('accepts a tick below the price tick only at the exact boundary', () => {
    const plan = v3ReadPlan('active-liquidity', target);
    const boundary = tickToSqrtPrice(100);
    for (const [tick, price] of [
      [100, boundary],
      [99, boundary],
      [100, boundary + 1n],
      [99, boundary - 1n],
      [MIN_TICK, tickToSqrtPrice(MIN_TICK + 1)],
      [MAX_TICK - 2, tickToSqrtPrice(MAX_TICK - 1)],
    ] as const) {
      expect(plan?.decode([slot0(tick, price), word(1n)]).tick).toBe(tick.toString());
    }
    for (const [tick, price] of [
      [99, boundary + 1n],
      [100, boundary - 1n],
      [101, boundary],
      [98, boundary],
      [MIN_TICK - 1, MIN_SQRT_PRICE],
    ] as const) {
      expect(() => plan?.decode([slot0(tick, price), word(1n)])).toThrow();
    }
  });

  it('rejects noncanonical single-value return data for every read', () => {
    const active = v3ReadPlan('active-liquidity', target);
    expect(active?.decode([slot0(0), word((1n << 128n) - 1n)]).liquidity).toBe(((1n << 128n) - 1n).toString());
    expect(() => active?.decode([slot0(0), word(1n << 128n)])).toThrow();
    expect(() => active?.decode([slot0(0), `${word(1n)}00` as Hex])).toThrow();
    for (const group of ['balances', 'fee-growth']) {
      const plan = v3ReadPlan(group, target);
      for (const answers of [
        [`${word(1n)}00` as Hex, word(2n)],
        [word(1n), `${word(2n)}00` as Hex],
      ]) {
        expect(() => plan?.decode(answers)).toThrow();
      }
    }
  });

  it('refuses an answer that is not the type, and has no plan for a group it cannot read', () => {
    expect(() => v3ReadPlan('balances', target)?.decode(['0x', word(1n)])).toThrow();
    expect(v3ReadPlan('depth', target)).toBeUndefined();
  });
});

describe('v3 creation event', () => {
  const created = { token0, token1, fee: 3000, tickSpacing: 60, pool };

  it('accepts the decoded arguments of PoolCreated', () => {
    expect(v3.parse.poolCreated(created)).toEqual(created);
  });

  it.each([
    { ...created, pool: '0x1' },
    { ...created, tickSpacing: 0 },
    { ...created, fee: 1_000_000 },
    { ...created, extra: 1 },
    { token0, token1, fee: 3000, pool },
  ])('refuses case %#', (args) => {
    expect(() => v3.parse.poolCreated(args)).toThrow();
  });
});

describe('v3 topics', () => {
  it('names the Swap event by its signature hash', () => {
    // keccak256("Swap(address,address,int256,int256,uint160,uint128,int24)"), the topic every v3 pool logs a swap under.
    expect(v3.topics.swap).toBe('0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67');
  });
});
