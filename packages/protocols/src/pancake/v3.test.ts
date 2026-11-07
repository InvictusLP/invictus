import { describe, expect, it } from 'vitest';
import { pancakeLogs } from '../../tests/pancake-logs.ts';
import { uniswapLogs } from '../../tests/uniswap-logs.ts';
import { swapFlow } from '../families/tick/swap.ts';
import { v3 as uniswapV3 } from '../uniswap/v3.ts';
import { v3 } from './v3.ts';

const swaps = pancakeLogs.filter((recorded) => recorded.event === 'Swap');
const swap = swaps[0];
if (!swap) throw new Error('No recorded swap');

/**
 * The decoder names the tokens of a created pool `token0` and `token1`, the stored rows `side0` and `side1`, and it
 * returns checksummed addresses where the rows hold the bytes read from the words, in lower case.
 */
const stored = (args: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name.replace('token', 'side'),
      typeof value === 'bigint' ? String(value) : typeof value === 'string' ? value.toLowerCase() : value,
    ]),
  );

describe('recorded PancakeSwap v3 logs', () => {
  it('cover every event kept, on each chain of the factory', () => {
    for (const chain of ['eip155:1', 'eip155:56', 'eip155:8453'])
      expect(
        pancakeLogs
          .filter((recorded) => recorded.chain === chain)
          .map((recorded) => recorded.event)
          .sort(),
      ).toEqual(['Burn', 'Collect', 'Initialize', 'Mint', 'PoolCreated', 'Swap']);
  });

  it.each(pancakeLogs.map((recorded) => [`${recorded.chain} ${recorded.event}`, recorded] as const))(
    'decodes %s to the arguments read from its words, exactly',
    (_name, recorded) => {
      const decode = recorded.event === 'PoolCreated' ? v3.decode.factory : v3.decode.pool;
      const result = decode(recorded.log);
      expect(result).toMatchObject({ ok: true, eventName: recorded.event });
      if (result.ok) expect(stored(result.args)).toStrictEqual(recorded.args);
    },
  );

  it('parses the arguments of every recorded PoolCreated', () => {
    for (const recorded of pancakeLogs.filter((entry) => entry.event === 'PoolCreated')) {
      const result = v3.decode.factory(recorded.log);
      if (!result.ok) throw new Error(result.error.message);
      const parsed = v3.parse.poolCreated(result.args);
      expect(parsed.pool.toLowerCase()).toBe(recorded.args.pool);
      expect(parsed.fee).toBe(recorded.args.fee);
    }
  });

  it('carries the protocol fees a swap set aside, which are in one token or none', () => {
    for (const { args } of swaps) {
      const fees = [BigInt(args.protocolFeesToken0 as string), BigInt(args.protocolFeesToken1 as string)];
      expect(fees.filter((fee) => fee > 0n).length).toBeLessThanOrEqual(1);
      // The fee comes out of the token that went in.
      const flow = swapFlow(BigInt(args.amount0 as string), BigInt(args.amount1 as string));
      expect(fees[flow.zeroForOne ? 1 : 0]).toBe(0n);
    }
    expect(swaps.some(({ args }) => args.protocolFeesToken0 !== '0' || args.protocolFeesToken1 !== '0')).toBe(true);
  });
});

describe('strictness against Uniswap v3', () => {
  const uniswapSwap = uniswapLogs.find((recorded) => recorded.variant === 'v3' && recorded.event === 'Swap');

  it('refuses a Uniswap v3 swap, whose event has another signature', () => {
    expect(v3.decode.pool(uniswapSwap?.log ?? swap.log)).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
  });

  it('is refused by the Uniswap v3 decoder for the same reason', () => {
    expect(uniswapV3.decode.pool(swap.log)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
  });

  it('refuses a swap without its protocol fee words and one with an extra word', () => {
    for (const data of [swap.log.data.slice(0, -128), `${swap.log.data}${'00'.repeat(32)}`])
      expect(v3.decode.pool({ ...swap.log, data })).toMatchObject({ ok: false, error: { reason: 'malformed-data' } });
  });

  it('refuses a protocol fee word with bits set above a uint128', () => {
    const dirty = `${swap.log.data.slice(0, -64)}${'01'.padStart(2, '0')}${swap.log.data.slice(-62)}`;
    expect(v3.decode.pool({ ...swap.log, data: dirty })).toMatchObject({
      ok: false,
      error: { reason: 'malformed-data' },
    });
  });

  it('refuses the factory events at the pool and the pool events at the factory', () => {
    const created = pancakeLogs.find((recorded) => recorded.event === 'PoolCreated');
    expect(v3.decode.pool(created?.log ?? swap.log)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(v3.decode.factory(swap.log)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
  });
});
