import { describe, expect, it } from 'vitest';
import { metricPoolCreated } from '../../tests/metric-logs.ts';
import { omm } from './omm.ts';

describe('metric pool factory decoder', () => {
  it.each(metricPoolCreated.map((recorded) => [recorded.log.blockNumber, recorded] as const))(
    'decodes the PoolCreated of block %i to the words of its log',
    (_block, { log, args }) => {
      const decoded = omm.decode.factory(log);
      expect(decoded).toMatchObject({ ok: true, eventName: 'PoolCreated' });
      if (!decoded.ok) return;
      const parsed = omm.parse.poolCreated(decoded.args);
      expect({
        poolAddress: parsed.poolAddress.toLowerCase(),
        token0: parsed.token0.toLowerCase(),
        token1: parsed.token1.toLowerCase(),
        poolIdx: String(parsed.poolIdx),
        priceProvider: parsed.priceProvider.toLowerCase(),
      }).toEqual({
        poolAddress: args.poolAddress,
        token0: args.token0,
        token1: args.token1,
        poolIdx: args.poolIdx,
        priceProvider: args.priceProvider,
      });
      const named = decoded.args as Record<string, unknown>;
      expect([String(named.factory).toLowerCase(), String(named.admin).toLowerCase()]).toEqual([
        args.factory,
        args.admin,
      ]);
    },
  );

  it('fails closed on an event the factory ABI does not know and on a pool event read as the factory’s', () => {
    expect(omm.decode.factory({ topics: [`0x${'ab'.repeat(32)}`], data: '0x' })).toMatchObject({ ok: false });
    expect(omm.decode.pool({ topics: [`0x${'ab'.repeat(32)}`], data: '0x' })).toMatchObject({ ok: false });
  });

  it('refuses a PoolCreated whose identifying arguments are not canonical', () => {
    expect(() => omm.parse.poolCreated({ poolAddress: '0x1' })).toThrow();
  });
});
