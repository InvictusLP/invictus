import { describe, expect, it } from 'vitest';
import { slipstreamLogs } from '../../tests/aerodrome-slipstream-logs.ts';
import { swapFlow } from '../families/tick/swap.ts';
import { slipstream } from './slipstream.ts';

const lower = (value: unknown) => (typeof value === 'string' ? value.toLowerCase() : String(value));

describe('slipstream decoders', () => {
  it('cover swaps, initialisation, liquidity changes and pool creation', () => {
    expect(new Set(slipstreamLogs.map((recorded) => recorded.event))).toEqual(
      new Set(['PoolCreated', 'Initialize', 'Swap', 'Mint', 'Burn', 'Collect']),
    );
  });

  it.each(slipstreamLogs.map((recorded) => [`${recorded.event} ${recorded.log.blockNumber}`, recorded] as const))(
    'decode %s to the words of its log',
    (_name, { event, log, args }) => {
      const factoryEvent = event === 'PoolCreated';
      const decoded = (factoryEvent ? slipstream.decode.factory : slipstream.decode.pool)(log);
      expect(decoded).toMatchObject({ ok: true, eventName: event });
      if (!decoded.ok) return;
      const read = factoryEvent ? slipstream.parse.poolCreated(decoded.args) : decoded.args;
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
    for (const { event, args } of slipstreamLogs) {
      if (event !== 'Swap') continue;
      if (args.amount0 == null || args.amount1 == null) {
        throw new Error('Swap fixture must include amount0 and amount1');
      }
      const flow = swapFlow(BigInt(args.amount0), BigInt(args.amount1));
      expect(flow.amountIn).toBeGreaterThan(0n);
    }
  });

  it('refuse a pool log read as the factory’s event, and a PoolCreated with a fee', () => {
    const swap = slipstreamLogs.find((recorded) => recorded.event === 'Swap');
    expect(slipstream.decode.factory(swap?.log ?? { topics: [], data: '0x' })).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
    expect(() =>
      slipstream.parse.poolCreated({
        token0: `0x${'1'.repeat(40)}`,
        token1: `0x${'2'.repeat(40)}`,
        fee: 500,
        tickSpacing: 1,
        pool: `0x${'3'.repeat(40)}`,
      }),
    ).toThrow();
  });
});
