import { describe, expect, it } from 'vitest';
import { ramsesLogs } from '../../tests/ramses-logs.ts';
import { swapFlow } from '../families/tick/swap.ts';
import { v3 } from './v3.ts';

const lower = (value: unknown) => (typeof value === 'string' ? value.toLowerCase() : String(value));

describe('ramses v3 decoders', () => {
  it('cover pool creation, initialisation, a liquidity change and swaps', () => {
    expect(new Set(ramsesLogs.map((recorded) => recorded.event))).toEqual(
      new Set(['PoolCreated', 'Initialize', 'Mint', 'Swap']),
    );
  });

  it.each(ramsesLogs.map((recorded) => [`${recorded.event} ${recorded.log.blockNumber}`, recorded] as const))(
    'decode %s to the words of its log',
    (_name, { event, log, args }) => {
      const factoryEvent = event === 'PoolCreated';
      const decoded = (factoryEvent ? v3.decode.factory : v3.decode.pool)(log);
      expect(decoded).toMatchObject({ ok: true, eventName: event });
      if (!decoded.ok) return;
      const read = factoryEvent ? v3.parse.poolCreated(decoded.args) : decoded.args;
      const named = Object.fromEntries(
        Object.entries(read as Record<string, unknown>).map(([name, value]) => [
          name.replace('token', 'side'),
          lower(value),
        ]),
      );
      expect(named).toEqual(Object.fromEntries(Object.entries(args).map(([name, value]) => [name, lower(value)])));
    },
  );

  it('give a swap whose amounts are the pool’s balance changes', () => {
    for (const { event, args } of ramsesLogs) {
      if (event !== 'Swap') continue;
      expect(args.amount0).toMatch(/^-?\d+$/);
      expect(args.amount1).toMatch(/^-?\d+$/);
      expect(swapFlow(BigInt(args.amount0 as string), BigInt(args.amount1 as string)).amountIn).toBeGreaterThan(0n);
    }
  });

  it('refuse a pool log read as the factory’s event, and a PoolCreated that is not canonical', () => {
    const swap = ramsesLogs.find((recorded) => recorded.event === 'Swap');
    expect(v3.decode.factory(swap?.log ?? { topics: [], data: '0x' })).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
    expect(() => v3.parse.poolCreated({ token0: '0x1', token1: '0x2' })).toThrow();
  });
});
