import { type LiveDelta, type LiveServerMessage, type PoolLiveState, SWAP_LIMIT } from '@invictus/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyPatch, mergePatch, type Patch } from './patch.ts';
import { createStream, type Dirty, ingest, join, resnapshot, type Stream, tick, type Watcher } from './tick.ts';

const topic = 'pool/base/uniswap/v3/base/0x4c36388be6f416a29c8d8eee81c771ce6be14b18';
const measuredAt = (value: string) => ({ status: 'exact' as const, value, observedAt: 1 });
const candleAt = (time: number, close: string) =>
  ({
    time,
    kind: 'traded',
    coverage: 'complete',
    basis: 'swap',
    open: '1',
    high: close,
    low: '1',
    close,
    volumeUsd: measuredAt('1'),
  }) as const;
const swapAt = (id: number) =>
  ({
    id: `s${id}`,
    time: id,
    side: 'buy',
    price: '1',
    base: '1',
    quote: '1',
    valueUsd: measuredAt('1'),
    trader: null,
    txHash: `0x${id}`,
  }) as const;

const initial: PoolLiveState = {
  price: measuredAt('1'),
  priceUsd: measuredAt('1'),
  interval: '1m',
  candle: candleAt(0, '1'),
  swaps: [],
  liquidityRevision: 0,
};

/** A client as the web folds a stream: a snapshot, then each delta only as the next sequence. */
function client(visible: boolean) {
  const frames: LiveServerMessage[] = [];
  let state: PoolLiveState | undefined;
  let seq = -1;
  const watcher: Watcher = {
    seq: 0,
    visible,
    send: (text) => {
      const message = JSON.parse(text) as LiveServerMessage;
      frames.push(message);
      if (message.type === 'snapshot') {
        state = message.state;
        seq = message.revision;
      } else if (message.type === 'delta') {
        if (message.revision !== seq + 1) throw new Error(`gap: ${seq} then ${message.revision}`);
        seq = message.revision;
        const { type: _type, topic: _topic, revision: _revision, ...patch } = message as LiveDelta;
        if (state) state = applyPatch(state, patch);
      }
    },
  };
  return { watcher, frames, state: () => state };
}

const newStream = (): { stream: Stream; dirty: Dirty } => ({
  stream: createStream(topic, initial, 0),
  dirty: new Set(),
});

const stepArbitrary = fc.record({
  tick: fc.boolean(),
  join: fc.constantFrom(null, null, null, true, false),
  bucket: fc.integer({ min: 0, max: 2 }),
  close: fc.integer({ min: 1, max: 9 }),
  swaps: fc.integer({ min: 0, max: 4 }),
  price: fc.boolean(),
  liquidity: fc.boolean(),
});

describe('live tick', () => {
  it('merges a run of deltas into the state of folding them one by one, in any grouping', () => {
    const delta = (i: number): Patch => ({
      asOf: i,
      price: measuredAt(String(i)),
      candle: candleAt(0, String(i)),
      swaps: [swapAt(2 * i + 1), swapAt(2 * i)],
      liquidityRevision: i,
    });
    const deltas = Array.from({ length: 40 }, (_, i) => delta(i + 1));
    const oneByOne = deltas.reduce(applyPatch, initial) as PoolLiveState;
    const merged = deltas.slice(1).reduce(mergePatch, deltas[0] as Patch);
    expect(applyPatch(initial, merged)).toEqual(oneByOne);
    expect(merged.swaps).toHaveLength(SWAP_LIMIT);
    const grouped = mergePatch(deltas.slice(0, 17).reduce(mergePatch), deltas.slice(17).reduce(mergePatch));
    expect(grouped).toEqual(merged);
  });

  it('sends 100 deltas of one second as at most 10 frames that fold to the same state, with no gap', () => {
    const { stream, dirty } = newStream();
    const watcher = client(true);
    join(stream, dirty, watcher.watcher);
    for (let t = 0; t < 10; t += 1) {
      for (let i = 1; i <= 10; i += 1) {
        const n = t * 10 + i;
        ingest(stream, dirty, {
          asOf: n,
          price: measuredAt(String(n)),
          candle: candleAt(0, String(n)),
          swaps: [swapAt(n)],
        });
      }
      tick(dirty, t + 1, 10);
    }
    const deltas = watcher.frames.filter((frame) => frame.type === 'delta');
    expect(deltas.length).toBeLessThanOrEqual(10);
    expect(watcher.state()).toEqual(stream.state);
    expect(stream.state.swaps).toHaveLength(SWAP_LIMIT);
    expect(dirty.size).toBe(0);
  });

  it('keeps hidden watchers to every tenth tick and still reaches the same state', () => {
    const { stream, dirty } = newStream();
    const hidden = client(false);
    join(stream, dirty, hidden.watcher);
    for (let n = 1; n <= 20; n += 1) {
      ingest(stream, dirty, { asOf: n, price: measuredAt(String(n)) });
      tick(dirty, n, 10);
    }
    expect(hidden.frames.filter((frame) => frame.type === 'delta')).toHaveLength(2);
    expect(hidden.state()).toEqual(stream.state);
  });

  it('snapshots a watcher that joins a dirty stream after the pending patch went to the others', () => {
    const { stream, dirty } = newStream();
    const first = client(true);
    join(stream, dirty, first.watcher);
    ingest(stream, dirty, { asOf: 1, price: measuredAt('2') });
    const late = client(false);
    join(stream, dirty, late.watcher);
    expect(late.frames).toEqual([]);
    tick(dirty, 1, 10);
    expect(first.frames.map((frame) => frame.type)).toEqual(['snapshot', 'delta']);
    expect(late.frames.map((frame) => frame.type)).toEqual(['snapshot']);
    expect(late.state()).toEqual(stream.state);
    ingest(stream, dirty, { asOf: 2, price: measuredAt('3') });
    tick(dirty, 10, 10);
    expect(late.state()).toEqual(stream.state);
  });

  it('coalesces repairs while patches are pending without replaying swaps to the requester', () => {
    const { stream, dirty } = newStream();
    const a = client(true);
    const b = client(false);
    for (const c of [a, b]) join(stream, dirty, c.watcher);
    ingest(stream, dirty, { asOf: 1, swaps: [swapAt(1)] });
    for (let i = 0; i < 20; i += 1) join(stream, dirty, a.watcher);
    expect(a.frames).toHaveLength(1);
    expect(b.frames).toHaveLength(1);
    tick(dirty, 1, 10);
    expect(a.frames.map((frame) => frame.type)).toEqual(['snapshot', 'snapshot']);
    expect(b.frames.map((frame) => frame.type)).toEqual(['snapshot', 'delta']);
    expect(a.state()).toEqual(stream.state);
    expect(b.state()).toEqual(stream.state);
    ingest(stream, dirty, { asOf: 2, swaps: [swapAt(2)] });
    tick(dirty, 10, 10);
    expect(a.state()).toEqual(stream.state);
    expect(b.state()).toEqual(stream.state);
    expect(a.watcher.seq).toBe(1);
    expect(b.watcher.seq).toBe(2);
  });

  it('gives every watcher a snapshot at sequence 0 when the stream is read again', () => {
    const { stream, dirty } = newStream();
    const a = client(true);
    join(stream, dirty, a.watcher);
    ingest(stream, dirty, { asOf: 1, price: measuredAt('2') });
    tick(dirty, 1, 10);
    resnapshot(stream, { ...initial, price: measuredAt('9') }, 5);
    expect(a.frames.at(-1)).toMatchObject({ type: 'snapshot', revision: 0, asOf: 5 });
    expect(a.watcher.seq).toBe(0);
  });

  it('keeps every client equal to the stream, with no gap and every closed bucket seen, for any run', () => {
    fc.assert(
      fc.property(fc.array(stepArbitrary, { minLength: 1, maxLength: 60 }), (steps) => {
        const { stream, dirty } = newStream();
        const clients = [client(true), client(false)];
        for (const c of clients) join(stream, dirty, c.watcher);
        const raw: { time: number; close: string }[] = [];
        let ticks = 0;
        let buckets = 0;
        let last = 0;
        steps.forEach((step, index) => {
          const n = index + 1;
          last = Math.max(last, step.bucket);
          const time = last * 60;
          if (raw.length > 0 && (raw.at(-1) as { time: number }).time !== time) buckets += 1;
          raw.push({ time, close: String(step.close) });
          ingest(stream, dirty, {
            asOf: n,
            candle: candleAt(time, String(step.close)),
            ...(step.price ? { price: measuredAt(String(n)) } : {}),
            ...(step.swaps > 0 ? { swaps: Array.from({ length: step.swaps }, (_, k) => swapAt(n * 10 + k)) } : {}),
            ...(step.liquidity ? { liquidityRevision: n } : {}),
          });
          if (step.join !== null) {
            const late = client(step.join);
            clients.push(late);
            join(stream, dirty, late.watcher);
          }
          if (step.tick) {
            ticks += 1;
            tick(dirty, ticks, 10);
          }
        });
        for (let k = 0; k < 10; k += 1) {
          ticks += 1;
          tick(dirty, ticks, 10);
        }
        const oracle = steps.reduce<PoolLiveState>(
          (state, step, index) =>
            applyPatch(state, {
              asOf: index + 1,
              candle: candleAt(raw[index]?.time ?? 0, String(step.close)),
              ...(step.price ? { price: measuredAt(String(index + 1)) } : {}),
              ...(step.swaps > 0
                ? { swaps: Array.from({ length: step.swaps }, (_, k) => swapAt((index + 1) * 10 + k)) }
                : {}),
              ...(step.liquidity ? { liquidityRevision: index + 1 } : {}),
            }),
          initial,
        );
        expect(stream.state).toEqual(oracle);
        for (const c of clients) expect(c.state()).toEqual(oracle);
        // The last candle of every bucket that was left behind reached the first client.
        const seen = clients[0]?.frames.flatMap((frame) =>
          frame.type === 'delta' && frame.candle ? [frame.candle] : [],
        );
        const closing = raw.filter((entry, i) => raw[i + 1] && (raw[i + 1] as { time: number }).time !== entry.time);
        for (const entry of closing)
          expect(
            seen?.some(
              (candle) => candle.time === entry.time && candle.kind === 'traded' && candle.close === entry.close,
            ),
          ).toBe(true);
        // At most one frame per tick, and one more for each bucket that closed.
        expect(clients[0]?.frames.filter((frame) => frame.type === 'delta').length).toBeLessThanOrEqual(
          ticks + buckets,
        );
      }),
      { numRuns: 300 },
    );
  });
});
