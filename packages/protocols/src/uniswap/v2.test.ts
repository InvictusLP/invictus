import { describe, expect, it } from 'vitest';
import { type RecordedV2Swap, uniswapV2Created, uniswapV2Swaps } from '../../tests/uniswap-v2-logs.ts';
import sources from './abi/sources.json' with { type: 'json' };
import { v2 } from './v2.ts';

describe('v2 topics', () => {
  it('are the topic0 of the recorded logs of those events', () => {
    expect(uniswapV2Swaps[0]?.swap.log.topics[0]).toBe(v2.topics.swap);
    expect(uniswapV2Swaps[0]?.after.log.topics[0]).toBe(v2.topics.sync);
    expect(uniswapV2Created[0]?.log.topics[0]).toBe(v2.topics.pairCreated);
  });
});

describe('v2 decoders', () => {
  it.each(uniswapV2Swaps.map((recorded) => [recorded.swap.log.blockNumber, recorded] as const))(
    'decode the Swap and the Syncs around it of block %i to the words of the logs',
    (_block, { before, swap, after }) => {
      const decoded = v2.decode.pair(swap.log);
      expect(decoded).toMatchObject({ ok: true, eventName: 'Swap' });
      if (!decoded.ok) return;
      const { sender, to, amount0In, amount1In, amount0Out, amount1Out } = decoded.args as Record<string, unknown>;
      expect({
        sender: (sender as string).toLowerCase(),
        to: (to as string).toLowerCase(),
        amount0In: String(amount0In),
        amount1In: String(amount1In),
        amount0Out: String(amount0Out),
        amount1Out: String(amount1Out),
      }).toEqual({ ...swap.args, sender: swap.args.sender?.toLowerCase(), to: swap.args.to?.toLowerCase() });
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

  it('decode PairCreated, with the argument the ABI leaves unnamed', () => {
    for (const { log, args } of uniswapV2Created) {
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

  it('refuse a log of an event they do not know, and a Swap read as the factory’s event', () => {
    const swap = (uniswapV2Swaps[0] as RecordedV2Swap).swap.log;
    expect(v2.decode.factory(swap)).toMatchObject({ ok: false, error: { reason: 'unknown-event' } });
    expect(v2.decode.pair({ topics: [`0x${'ab'.repeat(32)}`], data: '0x' })).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
  });

  it('refuse a Swap whose data is cut short or has extra bytes', () => {
    const swap = (uniswapV2Swaps[0] as RecordedV2Swap).swap.log;
    expect(v2.decode.pair({ ...swap, data: swap.data.slice(0, -64) })).toMatchObject({ ok: false });
    expect(v2.decode.pair({ ...swap, data: `${swap.data}${'00'.repeat(32)}` })).toMatchObject({ ok: false });
  });
});

describe('what the recorded swaps show about a v2 pair', () => {
  it('moves the reserves by the input less the output, so Sync after a swap is the truth to take', () => {
    for (const { before, swap, after } of uniswapV2Swaps) {
      const a = swap.args;
      expect(BigInt(after.args.reserve0)).toBe(
        BigInt(before.args.reserve0) + BigInt(a.amount0In as string) - BigInt(a.amount0Out as string),
      );
      expect(BigInt(after.args.reserve1)).toBe(
        BigInt(before.args.reserve1) + BigInt(a.amount1In as string) - BigInt(a.amount1Out as string),
      );
    }
  });

  it('has the fee the variant says', () => {
    expect(v2.feePpb).toBe(3_000_000n);
  });
});

describe('v2 ABI sources', () => {
  it('are Sourcify, from the Ethereum contracts the deployment names', () => {
    for (const name of ['v2-factory.json', 'v2-pair.json'] as const)
      expect(sources[name].url).toBe(`https://sourcify.dev/server/v2/contract/1/${sources[name].address}`);
  });
});
