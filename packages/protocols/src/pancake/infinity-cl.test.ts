import { describe, expect, it } from 'vitest';
import { pancakeInfinityClLogs, pancakeLogs } from '../../tests/pancake-logs.ts';
import { uniswapLogs } from '../../tests/uniswap-logs.ts';
import { singletonSwapFlow } from '../families/singleton/deltas.ts';
import { v4 as uniswapV4 } from '../uniswap/v4.ts';
import { reviewHook } from './hooks.ts';
import { infinityCl, tickSpacingOf } from './infinity-cl.ts';

const recordedLogs = pancakeInfinityClLogs;
const initializes = recordedLogs.filter((recorded) => recorded.event === 'Initialize');
const plain = initializes.find((recorded) => /^0x0{40}$/.test(String(recorded.args.hooks)));
const hooked = initializes.find((recorded) => !/^0x0{40}$/.test(String(recorded.args.hooks)));
if (!plain || !hooked) throw new Error('The fixture needs a pool without a hook and one with a hook');

/** The stored rows hold addresses as read from the words, in lower case; the decoder checksums them. */
const stored = (args: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name,
      typeof value === 'bigint' ? String(value) : typeof value === 'string' ? value.toLowerCase() : value,
    ]),
  );
const decodeArgs = (recorded: (typeof recordedLogs)[number], log = recorded.log) => {
  const result = infinityCl.decode.poolManager(log);
  if (!result.ok) throw new Error(result.error.message);
  return result.args;
};
const parse = (recorded: (typeof recordedLogs)[number], overrides: Record<string, unknown> = {}) =>
  infinityCl.parse.initialize({ ...decodeArgs(recorded), ...overrides }, recorded.log.address);

describe('recorded Infinity CL logs', () => {
  it('come from both pool managers', () => {
    expect([...new Set(recordedLogs.map((recorded) => recorded.chain))].sort()).toEqual(['eip155:4663', 'eip155:56']);
  });

  it('cover the pool manager events kept', () => {
    expect([...new Set(recordedLogs.map((recorded) => recorded.event))].sort()).toEqual([
      'Donate',
      'DynamicLPFeeUpdated',
      'Initialize',
      'ModifyLiquidity',
      'ProtocolFeeUpdated',
      'Swap',
    ]);
  });

  it.each(recordedLogs.map((recorded) => [`${recorded.chain} ${recorded.event}`, recorded] as const))(
    'decodes %s to the arguments read from its words, exactly',
    (_name, recorded) => {
      const result = infinityCl.decode.poolManager(recorded.log);
      expect(result).toMatchObject({ ok: true, eventName: recorded.event });
      if (result.ok) expect(stored(result.args)).toStrictEqual(recorded.args);
    },
  );

  it('reads a swap as the swapper sees it, and its flow as the pool sees it', () => {
    for (const { args } of recordedLogs.filter((recorded) => recorded.event === 'Swap')) {
      const flow = singletonSwapFlow(BigInt(args.amount0 as string), BigInt(args.amount1 as string));
      // A negative amount is what the swapper paid; the pool received it, so token0 came in when amount0 is negative.
      expect(flow.zeroForOne).toBe(BigInt(args.amount0 as string) < 0n);
    }
  });
});

describe('parse.initialize', () => {
  it('parses every recorded Initialize, on both managers, with its id equal to the hash of its key', () => {
    expect(initializes.map((recorded) => recorded.chain)).toContain('eip155:4663');
    for (const recorded of initializes) expect(parse(recorded).id).toBe(recorded.args.id);
  });

  it('gives the key of a pool without a hook, its tick spacing and its id checked against its fields', () => {
    const parsed = parse(plain);
    expect(parsed.id).toBe(plain.args.id);
    expect(parsed.tickSpacing).toBe(1);
    expect(parsed.fee).toBe(949_799);
    expect(parsed.currency0).toEqual({ kind: 'address', value: plain.args.currency0 });
    expect(parsed.key.poolManager.toLowerCase()).toBe(plain.log.address);
    expect(reviewHook(parsed.key, new Set())).toEqual({ ok: true, hook: null });
  });

  it('maps the native currency, and reads the callbacks of a hooked pool from its parameters', () => {
    const parsed = parse(hooked);
    expect(parsed.currency0).toEqual({ kind: 'native' });
    expect(parsed.tickSpacing).toBe(60);
    // Bits 0, 7 and 11 of 0x0881, read by hand: before initialize, after swap, after swap returns delta.
    const verdict = reviewHook(parsed.key, new Set([String(hooked.args.hooks)]));
    expect(verdict.ok).toBe(true);
    if (verdict.ok && verdict.hook)
      expect(
        Object.entries(verdict.callbacks)
          .filter(([, on]) => on)
          .map(([name]) => name),
      ).toEqual(['beforeInitialize', 'afterSwap', 'afterSwapReturnsDelta']);
  });

  it('stops the hooked pool until its hook is reviewed', () => {
    expect(reviewHook(parse(hooked).key, new Set())).toEqual({ ok: false, reason: 'hook not reviewed' });
  });

  it('refuses an id that is not the hash of the key, or a key under another manager', () => {
    expect(() => parse(plain, { id: `0x${'11'.repeat(32)}` })).toThrow('hash of its key');
    expect(() => infinityCl.parse.initialize(decodeArgs(plain), '0xeE04c68742e6Bf434bE8039580D2e89BBE55bc6f')).toThrow(
      'hash of its key',
    );
  });

  it('refuses currencies that are not ascending, a fee above 100% that is not the dynamic flag, and bad parameters', () => {
    const { currency0, currency1 } = decodeArgs(plain);
    expect(() => parse(plain, { currency0: currency1, currency1: currency0 })).toThrow('not ascending');
    expect(() => parse(plain, { fee: 1_000_001 })).toThrow('Fee above its maximum');
    expect(() => parse(plain, { sqrtPriceX96: 0n })).toThrow();
    expect(() => parse(plain, { extra: 1 })).toThrow();
  });
});

describe('tickSpacingOf', () => {
  const parameters = (value: bigint) => `0x${value.toString(16).padStart(64, '0')}` as const;

  it('reads bits 16..39 and refuses 0, past int16, or any bit above 39', () => {
    expect(tickSpacingOf(parameters(0x3c0881n))).toBe(60);
    expect(tickSpacingOf(parameters(0x7fff0000n))).toBe(32_767);
    expect(() => tickSpacingOf(parameters(0x881n))).toThrow('out of range');
    expect(() => tickSpacingOf(parameters(0x8000_0000n))).toThrow('out of range');
    expect(() => tickSpacingOf(parameters((1n << 40n) | 0x10000n))).toThrow('Unused bits');
  });
});

describe('strictness against other events', () => {
  const swap = recordedLogs.find((recorded) => recorded.event === 'Swap');
  const uniswapSwap = uniswapLogs.find((recorded) => recorded.variant === 'v4' && recorded.event === 'Swap');

  it('refuses the Uniswap v4 events, whose signatures differ, and is refused by its decoder', () => {
    expect(infinityCl.decode.poolManager(uniswapSwap?.log ?? plain.log)).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
    expect(uniswapV4.decode.poolManager(plain.log)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(uniswapV4.decode.poolManager(swap?.log ?? plain.log)).toMatchObject({ ok: false });
  });

  it('refuses the PancakeSwap v3 events at the pool manager', () => {
    const v3 = pancakeLogs.find((recorded) => recorded.event === 'Swap');
    expect(infinityCl.decode.poolManager(v3?.log ?? plain.log)).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
  });

  it('refuses a swap with a word short or one extra', () => {
    for (const data of [swap?.log.data.slice(0, -64), `${swap?.log.data}${'00'.repeat(32)}`])
      expect(infinityCl.decode.poolManager({ ...(swap?.log ?? plain.log), data: data ?? '0x' })).toMatchObject({
        ok: false,
        error: { reason: 'malformed-data' },
      });
  });
});
