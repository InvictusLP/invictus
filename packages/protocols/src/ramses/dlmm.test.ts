import { describe, expect, it } from 'vitest';
import { dlmmLogs } from '../../tests/ramses-dlmm-logs.ts';
import { unpackAmounts } from '../families/bin/amounts.ts';
import { dlmm } from './dlmm.ts';

const lower = (value: unknown) => (typeof value === 'string' ? value.toLowerCase() : String(value));
const list = (value: unknown) => (Array.isArray(value) ? value.map(lower).join(',') : lower(value));

describe('dlmm decoders', () => {
  it('cover pair creation, swaps and liquidity changes', () => {
    expect(new Set(dlmmLogs.map((recorded) => recorded.event))).toEqual(
      new Set(['LBPairCreated', 'Swap', 'DepositedToBins', 'WithdrawnFromBins']),
    );
  });

  it.each(dlmmLogs.map((recorded) => [`${recorded.event} ${recorded.log.blockNumber}`, recorded] as const))(
    'decode %s to the words of its log',
    (_name, { event, log, args }) => {
      const factoryEvent = event === 'LBPairCreated';
      const decoded = (factoryEvent ? dlmm.decode.factory : dlmm.decode.pair)(log);
      expect(decoded).toMatchObject({ ok: true, eventName: event });
      if (!decoded.ok) return;
      const read = decoded.args as Record<string, unknown>;
      if (factoryEvent) {
        const parsed = dlmm.parse.pairCreated(read);
        expect({
          side0: lower(parsed.tokenX),
          side1: lower(parsed.tokenY),
          binStep: String(parsed.binStep),
          pair: lower(parsed.LBPair),
          index: String(parsed.pid),
        }).toEqual(args);
      } else if (event === 'Swap') {
        for (const name of [
          'sender',
          'to',
          'id',
          'amountsIn',
          'amountsOut',
          'volatilityAccumulator',
          'totalFees',
          'protocolFees',
        ])
          expect(lower(read[name])).toBe(lower(args[name]));
        const [paidIn, paidOut] = [
          unpackAmounts(read.amountsIn as `0x${string}`),
          unpackAmounts(read.amountsOut as `0x${string}`),
        ];
        expect([paidIn.amount0, paidIn.amount1, paidOut.amount0, paidOut.amount1].map(String)).toEqual(
          ['amountInX', 'amountInY', 'amountOutX', 'amountOutY'].map((name) => args[name]),
        );
      } else {
        for (const name of ['sender', 'to', 'ids', 'amounts']) expect(list(read[name])).toBe(lower(args[name]));
      }
    },
  );

  it('refuse a pair log read as the factory’s event, and a PairCreated that is not canonical', () => {
    const swap = dlmmLogs.find((recorded) => recorded.event === 'Swap');
    expect(dlmm.decode.factory(swap?.log ?? { topics: [], data: '0x' })).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
    expect(() => dlmm.parse.pairCreated({ tokenX: '0x1' })).toThrow();
  });
});
