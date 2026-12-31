import { type LiveDelta, type LiveSnapshot, liveServerMessageSchema, SWAP_LIMIT } from '@invictus/schemas';
import { describe, expect, it } from 'vitest';
import { foldDeltas, fromSnapshot, lastTradeOf } from './live';

const topic = 'pool/robinhood/uniswap/v3/uniswap-v3/0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca';
const AT = 1798630893;
const swap = (id: string, time: number, side = 'sell') => ({
  id,
  time,
  side,
  price: '1584.836893996316677021',
  base: '419360597622195840',
  quote: '664618147',
  valueUsd: { status: 'unavailable', reason: 'no USD value stored for this swap' },
  trader: null,
  txHash: `0x${id}`,
});
const latest = swap('149750402-8', AT);
const snapshot = (swaps: unknown[], revision = 1, asOf = AT + 52) =>
  fromSnapshot(
    liveServerMessageSchema.parse({
      type: 'snapshot',
      topic,
      revision,
      asOf,
      state: {
        price: { status: 'exact', value: '1584.935330188806971974', observedAt: AT },
        priceUsd: { status: 'unavailable', reason: 'no USD price' },
        interval: '15m',
        candle: { time: AT - (AT % 900), kind: 'missing', coverage: 'missing', reason: 'no-data' },
        swaps,
        liquidityRevision: 1,
      },
    }) as LiveSnapshot,
  );
const delta = (revision: number, swaps: unknown[]) =>
  liveServerMessageSchema.parse({ type: 'delta', topic, revision, asOf: AT + 60, swaps }) as LiveDelta;

describe('the last trade', () => {
  it('is the newest swap, not a liquidity change after it', () => {
    expect(lastTradeOf(snapshot([swap('add', AT + 9, 'add'), latest, swap('old', AT - 9)]))?.id).toBe(latest.id);
    expect(lastTradeOf(snapshot([swap('remove', AT, 'remove')]))).toBeNull();
    expect(lastTradeOf(null)).toBeNull();
  });

  it('follows a newer swap, the later of two in one second first', () => {
    const state = foldDeltas(snapshot([latest]), [delta(2, [swap('next', AT)]), delta(3, [swap('newest', AT + 1)])]);
    expect(state.swaps.map(({ id }) => id)).toEqual(['newest', 'next', latest.id]);
  });

  it('is not replaced by older swaps that arrive late, however many', () => {
    const late = Array.from({ length: SWAP_LIMIT }, (_, index) => swap(`late-${index}`, AT - 100 - index));
    const state = foldDeltas(snapshot([latest]), [delta(2, late)]);
    expect(lastTradeOf(state)?.id).toBe(latest.id);
    expect(state.swaps).toHaveLength(SWAP_LIMIT);
  });

  it('does not count a swap sent twice', () => {
    const state = snapshot([latest]);
    expect(foldDeltas(state, [delta(2, [latest])]).swaps).toHaveLength(1);
    const next = swap('next', AT + 1);
    expect(foldDeltas(state, [delta(2, [next, next])]).swaps.map(({ id }) => id)).toEqual(['next', latest.id]);
    expect(foldDeltas(state, [delta(1, [swap('replayed', AT + 5)])])).toBe(state);
  });

  it('follows a new snapshot, back in time too, and keeps the time of the trade over a reconnection', () => {
    expect(lastTradeOf(snapshot([latest], 1, AT + 300))?.time).toBe(AT);
    expect(lastTradeOf(snapshot([swap('149750401-2', AT - 20)], 2))?.id).toBe('149750401-2');
    expect(lastTradeOf(snapshot([], 3))).toBeNull();
  });
});
