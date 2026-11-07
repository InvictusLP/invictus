import { describe, expect, it } from 'vitest';
import { pancakeInfinityBinLogs, pancakeInfinityClLogs } from '../../tests/pancake-logs.ts';
import { singletonSwapFlow } from '../families/singleton/deltas.ts';
import { reviewHook } from './hooks.ts';
import { binStepOf, infinityBin, unpackAmounts } from './infinity-bin.ts';
import { infinityCl } from './infinity-cl.ts';

const recordedLogs = pancakeInfinityBinLogs;
const initializes = recordedLogs.filter((recorded) => recorded.event === 'Initialize');
const plain = initializes.find((recorded) => /^0x0{40}$/.test(String(recorded.args.hooks)));
const hooked = initializes.find((recorded) => !/^0x0{40}$/.test(String(recorded.args.hooks)));
if (!plain || !hooked) throw new Error('The fixture needs a pool without a hook and one with a hook');

const lower = (value: unknown): unknown =>
  typeof value === 'bigint'
    ? String(value)
    : typeof value === 'string'
      ? value.toLowerCase()
      : Array.isArray(value)
        ? value.map(lower)
        : value;
/** The stored rows hold addresses and words as read from the log, in lower case; the decoder checksums addresses. */
const stored = (args: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(Object.entries(args).map(([name, value]) => [name, lower(value)]));
const decodeArgs = (recorded: (typeof recordedLogs)[number]) => {
  const result = infinityBin.decode.poolManager(recorded.log);
  if (!result.ok) throw new Error(result.error.message);
  return result.args;
};
const parse = (recorded: (typeof recordedLogs)[number], overrides: Record<string, unknown> = {}) =>
  infinityBin.parse.initialize({ ...decodeArgs(recorded), ...overrides }, recorded.log.address);
const parameters = (value: bigint) => `0x${value.toString(16).padStart(64, '0')}` as const;

describe('recorded Infinity Bin logs', () => {
  it('cover the pool manager events kept', () => {
    expect([...new Set(recordedLogs.map((recorded) => recorded.event))].sort()).toEqual([
      'Burn',
      'DynamicLPFeeUpdated',
      'Initialize',
      'Mint',
      'ProtocolFeeUpdated',
      'Swap',
    ]);
  });

  it.each(recordedLogs.map((recorded) => [`${recorded.chain} ${recorded.event}`, recorded] as const))(
    'decodes %s to the arguments read from its words, exactly',
    (_name, recorded) => {
      const result = infinityBin.decode.poolManager(recorded.log);
      expect(result).toMatchObject({ ok: true, eventName: recorded.event });
      if (result.ok) expect(stored(result.args)).toStrictEqual(recorded.args);
    },
  );

  it('carries one packed amount for each bin of a Mint and a Burn', () => {
    for (const { args } of recordedLogs.filter((r) => r.event === 'Mint' || r.event === 'Burn')) {
      const ids = args.ids as readonly string[];
      expect(ids.length).toBeGreaterThan(1);
      expect((args.amounts as readonly string[]).length).toBe(ids.length);
      expect(ids.map(BigInt)).toEqual([...ids.map(BigInt)].sort((a, b) => (a < b ? -1 : 1)));
    }
  });

  it('reads a swap as the swapper sees it, as the pool manager of the singleton family does', () => {
    for (const { args } of recordedLogs.filter((recorded) => recorded.event === 'Swap')) {
      const flow = singletonSwapFlow(BigInt(args.amount0 as string), BigInt(args.amount1 as string));
      expect(flow.zeroForOne).toBe(BigInt(args.amount0 as string) < 0n);
    }
  });
});

describe('unpackAmounts', () => {
  it('puts the first amount in the low 128 bits and the second above, as read by hand from recorded words', () => {
    const [mint] = recordedLogs.filter((recorded) => recorded.event === 'Mint');
    const burns = recordedLogs.filter((recorded) => recorded.event === 'Burn');
    const first = (recorded: (typeof recordedLogs)[number] | undefined): `0x${string}` => {
      const word = (recorded?.args.amounts as readonly `0x${string}`[] | undefined)?.[0];
      if (!word) throw new Error('The fixture lacks a Mint or Burn');
      return word;
    };
    // 0x…01913f66d00b4b45 in the high half and nothing below.
    expect(unpackAmounts(first(mint))).toEqual({ amount0: 0n, amount1: 112_941_176_470_588_229n });
    // 0x…0166e54a90d495bc2c in the low half and nothing above.
    expect(unpackAmounts(first(burns[0]))).toEqual({ amount0: 25_861_158_421_147_270_188n, amount1: 0n });
    // 0x…01 in the high half and 0x…01b5ebc17614c6c98e in the low half.
    expect(unpackAmounts(first(burns[1]))).toEqual({ amount0: 31_555_527_927_000_385_934n, amount1: 1n });
  });

  it('refuses anything that is not one 32-byte word', () => {
    expect(() => unpackAmounts('0x01')).toThrow(TypeError);
  });
});

describe('parse.initialize', () => {
  it('parses every recorded Initialize, with its id equal to the hash of its key', () => {
    for (const recorded of initializes) expect(parse(recorded).id).toBe(recorded.args.id);
  });

  it('gives the bin step of a pool without a hook, whose callbacks are none', () => {
    const parsed = parse(plain);
    expect(parsed.binStep).toBe(100);
    expect(parsed.activeId).toBe(8_388_076);
    expect(parsed.currency1).toEqual({ kind: 'address', value: plain.args.currency1 });
    expect(reviewHook(parsed.key, new Set())).toEqual({ ok: true, hook: null });
  });

  it('reads the callbacks of a hooked pool from its parameters, and stops it until the hook is reviewed', () => {
    const parsed = parse(hooked);
    expect(parsed.binStep).toBe(3);
    expect(reviewHook(parsed.key, new Set())).toEqual({ ok: false, reason: 'hook not reviewed' });
    const verdict = reviewHook(parsed.key, new Set([String(hooked.args.hooks)]));
    // Bits 6 and 10 of 0x0440, read by hand: before swap and before swap returns delta.
    if (verdict.ok && verdict.hook)
      expect(
        Object.entries(verdict.callbacks)
          .filter(([, on]) => on)
          .map(([name]) => name),
      ).toEqual(['beforeSwap', 'beforeSwapReturnsDelta']);
    else throw new Error('The reviewed hook was stopped');
  });

  it('refuses a forged id, a manager that did not emit it, a fee above 10% and an activeId past 24 bits', () => {
    expect(() => parse(plain, { id: `0x${'11'.repeat(32)}` })).toThrow('hash of its key');
    expect(() => infinityBin.parse.initialize(decodeArgs(plain), '0xeE04c68742e6Bf434bE8039580D2e89BBE55bc6f')).toThrow(
      'hash of its key',
    );
    expect(() => parse(plain, { fee: 100_001 })).toThrow('Fee above its maximum');
    expect(() => parse(plain, { activeId: 0x1000000 })).toThrow();
    expect(() => parse(plain, { extra: 1 })).toThrow();
  });
});

describe('binStepOf', () => {
  it('reads bits 16..31 and refuses 0 and any bit above 31', () => {
    expect(binStepOf(parameters(0x30440n))).toBe(3);
    expect(binStepOf(parameters(0xffff0000n))).toBe(65_535);
    expect(() => binStepOf(parameters(0x440n))).toThrow('out of range');
    expect(() => binStepOf(parameters((1n << 32n) | 0x10000n))).toThrow('Unused bits');
  });
});

describe('strictness against the CL pool manager', () => {
  const swap = recordedLogs.find((recorded) => recorded.event === 'Swap');
  const clSwap = pancakeInfinityClLogs.find((recorded) => recorded.event === 'Swap');

  it('refuses the CL events, whose signatures differ, and is refused by the CL decoder', () => {
    expect(infinityBin.decode.poolManager(clSwap?.log ?? plain.log)).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
    expect(infinityCl.decode.poolManager(swap?.log ?? plain.log)).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
  });

  it('refuses a Mint with a word cut off', () => {
    const mint = recordedLogs.find((recorded) => recorded.event === 'Mint');
    expect(
      infinityBin.decode.poolManager({ ...(mint?.log ?? plain.log), data: (mint?.log.data ?? '0x').slice(0, -64) }),
    ).toMatchObject({ ok: false });
  });
});
