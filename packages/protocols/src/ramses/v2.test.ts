import { describe, expect, it } from 'vitest';
import { ramsesCreated, ramsesSwaps } from '../../tests/ramses-v2-logs.ts';
import { v2 } from './v2.ts';

describe('ramses v2 decoders', () => {
  it.each(ramsesSwaps.map((recorded) => [recorded.swap.log.blockNumber, recorded] as const))(
    'decode the Swap and the Syncs around it of block %i to the words of the logs',
    (_block, { before, swap, after }) => {
      const decoded = v2.decode.pair(swap.log);
      expect(decoded).toMatchObject({ ok: true, eventName: 'Swap' });
      if (!decoded.ok) return;
      const named = ['amount0In', 'amount1In', 'amount0Out', 'amount1Out'];
      expect(named.map((name) => String((decoded.args as Record<string, unknown>)[name]))).toEqual(
        named.map((name) => swap.args[name]),
      );
      for (const sync of [before, after]) {
        const decodedSync = v2.decode.pair(sync.log);
        expect(decodedSync).toMatchObject({ ok: true, eventName: 'Sync' });
        if (decodedSync.ok)
          expect({ reserve0: String(decodedSync.args.reserve0), reserve1: String(decodedSync.args.reserve1) }).toEqual(
            sync.args,
          );
      }
    },
  );

  it('decodes the PairCreated of the factory, whose fourth word is the pair’s index', () => {
    expect(ramsesCreated.length).toBeGreaterThan(0);
    for (const { log, args } of ramsesCreated) {
      const decoded = v2.decode.factory(log);
      expect(decoded).toMatchObject({ ok: true, eventName: 'PairCreated' });
      if (!decoded.ok) continue;
      const parsed = v2.parse.pairCreated(decoded.args);
      expect({
        side0: parsed.token0.toLowerCase(),
        side1: parsed.token1.toLowerCase(),
        pair: parsed.pair.toLowerCase(),
        index: String(parsed.unnamed3),
      }).toEqual(args);
    }
  });

  it('refuse a Swap read as the factory’s event, and a log of an event they do not know', () => {
    const [recorded] = ramsesSwaps;
    expect(v2.decode.factory(recorded?.swap.log ?? { topics: [], data: '0x' })).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
    expect(v2.decode.pair({ topics: [`0x${'ab'.repeat(32)}`], data: '0x' })).toMatchObject({ ok: false });
  });
});
