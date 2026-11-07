import { describe, expect, it } from 'vitest';
import { aerodromeCreated, aerodromeSwaps } from '../../tests/aerodrome-logs.ts';
import { v2 } from './v2.ts';

describe('v2 decoders', () => {
  it.each(aerodromeSwaps.map((recorded) => [recorded.swap.log.blockNumber, recorded] as const))(
    'decode the Swap and the Syncs around it of block %i to the words of the logs',
    (_block, { before, swap, after }) => {
      const decoded = v2.decode.pool(swap.log);
      expect(decoded).toMatchObject({ ok: true, eventName: 'Swap' });
      if (!decoded.ok) return;
      const { amount0In, amount1In, amount0Out, amount1Out } = decoded.args as Record<string, unknown>;
      expect([amount0In, amount1In, amount0Out, amount1Out].map(String)).toEqual(
        ['amount0In', 'amount1In', 'amount0Out', 'amount1Out'].map((name) => swap.args[name]),
      );
      for (const sync of [before, after]) {
        const decodedSync = v2.decode.pool(sync.log);
        expect(decodedSync).toMatchObject({ ok: true, eventName: 'Sync' });
        if (decodedSync.ok)
          expect({ reserve0: String(decodedSync.args.reserve0), reserve1: String(decodedSync.args.reserve1) }).toEqual(
            sync.args,
          );
      }
    },
  );

  it('decode PoolCreated, with the argument the ABI leaves unnamed', () => {
    for (const { log, args } of aerodromeCreated) {
      const decoded = v2.decode.factory(log);
      expect(decoded).toMatchObject({ ok: true, eventName: 'PoolCreated' });
      if (!decoded.ok) continue;
      const parsed = v2.parse.poolCreated(decoded.args);
      expect({
        side0: parsed.token0.toLowerCase(),
        side1: parsed.token1.toLowerCase(),
        stable: parsed.stable ? '1' : '0',
        pool: parsed.pool.toLowerCase(),
        index: String(parsed.unnamed4),
      }).toEqual(args);
    }
  });

  it('refuse a Swap read as the factory’s event, and a log of an event they do not know', () => {
    const [recorded] = aerodromeSwaps;
    expect(v2.decode.factory(recorded?.swap.log ?? { topics: [], data: '0x' })).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
    expect(v2.decode.pool({ topics: [`0x${'ab'.repeat(32)}`], data: '0x' })).toMatchObject({ ok: false });
  });

  it('refuse a PoolCreated whose arguments are not the canonical ones', () => {
    expect(() => v2.parse.poolCreated({ token0: '0x1', token1: '0x2' })).toThrow();
  });
});
