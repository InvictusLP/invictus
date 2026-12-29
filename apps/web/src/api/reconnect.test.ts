import { CANDLE_INTERVALS, type LiveClientMessage, type LiveServerMessage } from '@invictus/schemas';
import { describe, expect, it } from 'vitest';
import type { LiveTransportFactory } from './live-transport.ts';
import { createFrameBatch, createLiveClient } from './realtime.ts';

// The live client's reconnect and resume, with a transport and a clock the test drives.
const TOPIC = 'pool/ethereum/uniswap/v4/main/0xabc';
const subscription = { interval: CANDLE_INTERVALS[0], screen: 'workstation' } as const;

const world = (random = 0) => {
  type Handlers = Parameters<LiveTransportFactory>[0];
  const connections: { handlers: Handlers; sent: LiveClientMessage[]; closed: boolean }[] = [];
  const connect: LiveTransportFactory = (handlers) => {
    const connection = { handlers, sent: [] as LiveClientMessage[], closed: false };
    connections.push(connection);
    return {
      send: (message) => void connection.sent.push(message),
      close: () => {
        connection.closed = true;
      },
    };
  };
  const waiting: { run: () => void; ms: number; id: number }[] = [];
  let next = 1;
  const timers = {
    set: (run: () => void, ms: number) => {
      waiting.push({ run, ms, id: next });
      return next++;
    },
    clear: (id: number) => {
      const at = waiting.findIndex((timer) => timer.id === id);
      if (at >= 0) waiting.splice(at, 1);
    },
  };
  const live = createLiveClient(connect, timers, () => random);
  const seen = { snapshots: [] as number[], deltas: [] as number[] };
  const subscribe = () =>
    live.subscribe(TOPIC, subscription, {
      onSnapshot: (message) => void seen.snapshots.push(message.revision),
      onDelta: (message) => void seen.deltas.push(message.revision),
    });
  const server = (index: number, message: Record<string, unknown>) =>
    connections[index]?.handlers.onMessage({ topic: TOPIC, ...message } as unknown as LiveServerMessage);
  /** Runs the one timer waiting, as the clock reaching it. */
  const tick = () => waiting.shift()?.run();
  return { live, connections, waiting, seen, subscribe, server, tick };
};

describe('the live client after a drop', () => {
  it('connects again after a second, subscribes the topic again and starts from a new snapshot', () => {
    const w = world();
    w.subscribe();
    w.connections[0]?.handlers.onOpen();
    w.server(0, { type: 'snapshot', revision: 7 });
    w.server(0, { type: 'delta', revision: 8 });
    expect(w.seen).toEqual({ snapshots: [7], deltas: [8] });

    w.connections[0]?.handlers.onClose();
    expect(w.live.status()).toBe('disconnected');
    expect(w.waiting.map((timer) => timer.ms)).toEqual([1000]);
    w.tick();
    expect(w.connections).toHaveLength(2);
    w.connections[1]?.handlers.onOpen();
    expect(w.live.status()).toBe('live');
    expect(w.connections[1]?.sent).toEqual([
      { type: 'subscribe', topic: TOPIC, interval: subscription.interval, screen: 'workstation', visible: true },
    ]);
    // The old revision means nothing on the new connection: a delta before the snapshot is dropped, the snapshot resumes.
    w.server(1, { type: 'delta', revision: 9 });
    w.server(1, { type: 'snapshot', revision: 12 });
    w.server(1, { type: 'delta', revision: 13 });
    expect(w.seen).toEqual({ snapshots: [7, 12], deltas: [8, 13] });
  });

  it('waits twice as long each time, gives up after six attempts and tries at once when asked', () => {
    const w = world();
    w.subscribe();
    w.connections[0]?.handlers.onOpen();
    const delays: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      w.connections.at(-1)?.handlers.onClose();
      const timer = w.waiting[0];
      if (!timer) break;
      delays.push(timer.ms);
      w.tick();
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16_000, 16_000]);
    expect(w.waiting).toHaveLength(0);
    expect(w.live.status()).toBe('disconnected');
    const opened = w.connections.length;
    w.live.reconnect();
    expect(w.connections).toHaveLength(opened + 1);
  });

  it('shortens each wait by a random share of up to half', () => {
    const w = world(0.5);
    w.subscribe();
    w.connections[0]?.handlers.onOpen();
    w.connections[0]?.handlers.onClose();
    expect(w.waiting.map((timer) => timer.ms)).toEqual([750]);
  });

  it('does not reconnect a client with nothing subscribed', () => {
    const w = world();
    const stop = w.subscribe();
    w.connections[0]?.handlers.onOpen();
    stop();
    w.connections[0]?.handlers.onClose();
    expect(w.waiting.filter((timer) => timer.ms < 30_000)).toHaveLength(0);
  });
});

describe('the live client resuming a topic', () => {
  it('waits for visibility and ignores a snapshot racing the unsubscribe', () => {
    const w = world();
    w.live.setVisible(false);
    w.subscribe();
    expect(w.connections).toHaveLength(0);
    w.live.setVisible(true);
    w.connections[0]?.handlers.onOpen();
    w.live.setVisible(false);
    w.server(0, { type: 'snapshot', revision: 3 });
    expect(w.seen.snapshots).toEqual([]);
    w.connections[0]?.handlers.onClose();
    expect(w.waiting).toHaveLength(0);
    w.live.setVisible(true);
    expect(w.connections).toHaveLength(2);
  });
  it('does not reopen an abandoned topic or take messages from a dropped socket', () => {
    const w = world();
    const stop = w.subscribe();
    w.connections[0]?.handlers.onOpen();
    w.connections[0]?.handlers.onClose();
    stop();
    w.tick();
    expect(w.connections).toHaveLength(1);
    w.subscribe();
    w.server(0, { type: 'snapshot', revision: 1 });
    expect(w.seen.snapshots).toEqual([]);
  });
  it('reports a gap and a topic refusal so polling can cover missing data', () => {
    const w = world();
    const events: string[] = [];
    w.live.subscribe(TOPIC, subscription, {
      onSnapshot: () => events.push('ready'),
      onDelta: () => events.push('tick'),
      onPending: () => events.push('waiting'),
    });
    w.connections[0]?.handlers.onOpen();
    w.server(0, { type: 'snapshot', revision: 1 });
    w.server(0, { type: 'delta', revision: 4 });
    w.server(0, { type: 'snapshot', revision: 6 });
    w.server(0, { type: 'error', code: 'unknown_topic', message: 'Topic unavailable' });
    w.server(0, { type: 'delta', revision: 7 });
    expect(events).toEqual(['ready', 'waiting', 'ready', 'waiting']);
  });

  it('asks one resync at a gap and ignores deltas until the snapshot', () => {
    const w = world();
    w.subscribe();
    w.connections[0]?.handlers.onOpen();
    w.server(0, { type: 'snapshot', revision: 1 });
    w.server(0, { type: 'delta', revision: 2 });
    w.server(0, { type: 'delta', revision: 4 });
    w.server(0, { type: 'delta', revision: 5 });
    expect(w.connections[0]?.sent.filter((message) => message.type === 'resync')).toEqual([
      { type: 'resync', topic: TOPIC },
    ]);
    w.server(0, { type: 'snapshot', revision: 5 });
    w.server(0, { type: 'delta', revision: 6 });
    expect(w.seen).toEqual({ snapshots: [1, 5], deltas: [2, 6] });
  });

  it('ignores a delta that is late or sent twice', () => {
    const w = world();
    w.subscribe();
    w.connections[0]?.handlers.onOpen();
    w.server(0, { type: 'snapshot', revision: 3 });
    w.server(0, { type: 'delta', revision: 4 });
    w.server(0, { type: 'delta', revision: 4 });
    w.server(0, { type: 'delta', revision: 2 });
    expect(w.seen.deltas).toEqual([4]);
  });

  it('unsubscribes while the tab is hidden and starts from a snapshot when it shows again', () => {
    const w = world();
    w.subscribe();
    w.connections[0]?.handlers.onOpen();
    w.server(0, { type: 'snapshot', revision: 1 });
    w.live.setVisible(false);
    w.server(0, { type: 'delta', revision: 2 });
    w.live.setVisible(true);
    expect(w.connections[0]?.sent.map((message) => message.type)).toEqual(['subscribe', 'unsubscribe', 'subscribe']);
    w.server(0, { type: 'delta', revision: 3 });
    w.server(0, { type: 'snapshot', revision: 9 });
    expect(w.seen).toEqual({ snapshots: [1, 9], deltas: [] });
  });
});

describe('a delta reaching the screen', () => {
  it('goes to the subscriber on arrival and reaches the cache within one frame, however many arrive', () => {
    const w = world();
    w.subscribe();
    w.connections[0]?.handlers.onOpen();
    w.server(0, { type: 'snapshot', revision: 1 });
    w.server(0, { type: 'delta', revision: 2 });
    // No timer sits between the wire and the subscriber: the API's own bound is the whole delay up to the next frame.
    expect(w.seen.deltas).toEqual([2]);
    expect(w.waiting).toHaveLength(0);

    const frames: (() => void)[] = [];
    const flushed: number[][] = [];
    const batch = createFrameBatch<number>(
      (items) => flushed.push(items),
      (run) => frames.push(run),
      () => undefined,
    );
    for (const revision of [3, 4, 5]) batch.push(revision);
    expect(frames).toHaveLength(1);
    frames[0]?.();
    expect(flushed).toEqual([[3, 4, 5]]);
  });
});
