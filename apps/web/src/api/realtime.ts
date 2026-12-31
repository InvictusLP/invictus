// The live update subscription: connect, resubscribe after a drop, and hand updates to the cache.
//
// One live client per browser tab, so every subscription of every screen shares one connection (docs/web-api.md, "Fan-
// out rules"). The protocol is a snapshot per subscription, then deltas with consecutive revisions; a gap asks for one
// resync. The wire format is `@invictus/schemas` (public/live.ts). The transport is behind `LiveTransport`: a WebSocket
// to the API, or the in-page mock, without touching a screen.
import {
  LIVE_SUBSCRIPTION_LIMIT,
  type LiveClientMessage,
  type LiveDelta,
  type LiveServerMessage,
  type LiveSnapshot,
  liveServerMessageSchema,
} from '@invictus/schemas';
import type { LiveTransport, LiveTransportFactory } from './live-transport.ts';

export type LiveStatus = 'idle' | 'connecting' | 'live' | 'disconnected';

type Subscriber = {
  onSnapshot: (message: LiveSnapshot) => void;
  onDelta: (message: LiveDelta) => void;
  onPending?: () => void;
};
// The topic is the name a subscriber passes beside these, and the key of its entry; it is written into the message
// when the message is sent.
type Subscription = Omit<Extract<LiveClientMessage, { type: 'subscribe' }>, 'type' | 'visible' | 'topic'>;
type Topic = Subscription & {
  subscribers: Set<Subscriber>;
  /** The revision of the last message applied, or null while waiting for a snapshot. */
  revision: number | null;
};

/** How long a connection with no subscription stays open, so a second page in the same tab reuses it. */
const IDLE_CLOSE_MS = 30_000;
/**
 * Reconnects after a drop: at most this many, waiting twice as long each time, from one second up to 16. Each wait is
 * shortened by up to half at random, so tabs dropped together by one restart do not come back together.
 */
const RECONNECT_ATTEMPTS = 6;
const reconnectDelay = (attempt: number, random: () => number) =>
  Math.round(Math.min(16_000, 1000 * 2 ** attempt) * (1 - random() / 2));

/**
 * A client that multiplexes topics over one transport. It is created once per tab (`liveClient`); tests create their
 * own with a fake transport and fake timers.
 */
export function createLiveClient(
  connect: LiveTransportFactory,
  timers: { set: (run: () => void, ms: number) => number; clear: (id: number) => void } = {
    set: (run, ms) => window.setTimeout(run, ms),
    clear: (id) => window.clearTimeout(id),
  },
  random: () => number = Math.random,
) {
  const topics = new Map<string, Topic>();
  const statusListeners = new Set<(status: LiveStatus) => void>();
  let transport: LiveTransport | null = null;
  let status: LiveStatus = 'idle';
  let visible = true;
  let attempts = 0;
  let idleTimer: number | null = null;
  let retryTimer: number | null = null;
  let opened = 0;

  const setStatus = (next: LiveStatus) => {
    if (next === status) return;
    status = next;
    for (const listener of statusListeners) listener(status);
  };
  const send = (message: LiveClientMessage) => {
    if (status === 'live') transport?.send(message);
  };
  const subscribeMessage = (name: string, topic: Topic): LiveClientMessage => ({
    type: 'subscribe',
    topic: name,
    interval: topic.interval,
    screen: topic.screen,
    visible,
  });

  const open = () => {
    if (transport || !visible || topics.size === 0) return;
    setStatus('connecting');
    opened += 1;
    const handle = connect({
      onOpen: () => {
        if (transport !== handle) return;
        attempts = 0;
        setStatus('live');
        // A new connection knows nothing: every topic starts again from a snapshot.
        for (const [name, topic] of topics) {
          topic.revision = null;
          if (visible) handle.send(subscribeMessage(name, topic));
        }
      },
      onMessage: (message) => {
        if (transport === handle && visible) receive(message);
      },
      onClose: () => {
        if (transport !== handle) return;
        transport = null;
        setStatus('disconnected');
        if (!visible || topics.size === 0 || attempts >= RECONNECT_ATTEMPTS) return;
        retryTimer = timers.set(
          () => {
            retryTimer = null;
            attempts += 1;
            open();
          },
          reconnectDelay(attempts, random),
        );
      },
    });
    transport = handle;
  };

  const receive = (message: LiveServerMessage) => {
    if (message.type === 'hello') return;
    if (message.type === 'error') {
      for (const [name, topic] of topics) {
        if (message.topic && message.topic !== name) continue;
        topic.revision = null;
        for (const subscriber of topic.subscribers) subscriber.onPending?.();
      }
      return;
    }
    const topic = topics.get(message.topic);
    if (!topic) return;
    if (message.type === 'snapshot') {
      topic.revision = message.revision;
      for (const subscriber of topic.subscribers) subscriber.onSnapshot(message);
      return;
    }
    // Before the snapshot, or while a resync is on its way, a delta has nothing to apply to.
    if (topic.revision === null) return;
    // A delta that is late or sent twice changes nothing.
    if (message.revision <= topic.revision) return;
    if (message.revision !== topic.revision + 1) {
      topic.revision = null;
      for (const subscriber of topic.subscribers) subscriber.onPending?.();
      send({ type: 'resync', topic: message.topic });
      return;
    }
    topic.revision = message.revision;
    for (const subscriber of topic.subscribers) subscriber.onDelta(message);
  };

  const closeWhenIdle = () => {
    if (idleTimer !== null) timers.clear(idleTimer);
    idleTimer = timers.set(() => {
      idleTimer = null;
      if (topics.size > 0) return;
      transport?.close();
      transport = null;
      setStatus('idle');
    }, IDLE_CLOSE_MS);
  };

  return {
    /** Subscribes to a topic. The returned function ends this subscriber; the topic ends with its last one. */
    subscribe(name: string, subscription: Subscription, subscriber: Subscriber) {
      if (idleTimer !== null) {
        timers.clear(idleTimer);
        idleTimer = null;
      }
      let topic = topics.get(name);
      if (topic && topic.interval !== subscription.interval) {
        // Another interval of the same pool: the server sends a snapshot with the new forming candle.
        topic.interval = subscription.interval;
        topic.revision = null;
        if (visible) send(subscribeMessage(name, topic));
      }
      if (!topic) {
        if (topics.size >= LIVE_SUBSCRIPTION_LIMIT) throw new Error('Too many live subscriptions in this tab');
        topic = { ...subscription, subscribers: new Set(), revision: null };
        topics.set(name, topic);
        if (visible) send(subscribeMessage(name, topic));
      }
      topic.subscribers.add(subscriber);
      open();
      const own = topic;
      return () => {
        own.subscribers.delete(subscriber);
        if (own.subscribers.size > 0 || topics.get(name) !== own) return;
        topics.delete(name);
        send({ type: 'unsubscribe', topic: name });
        if (topics.size === 0) closeWhenIdle();
      };
    },
    /**
     * A hidden tab stops reading: every topic is unsubscribed on the server. When the tab shows again, each topic is
     * subscribed again and starts from a snapshot: one resync, however long the tab was hidden.
     */
    setVisible(next: boolean) {
      if (next === visible) return;
      visible = next;
      if (!visible && retryTimer !== null) {
        timers.clear(retryTimer);
        retryTimer = null;
      }
      if (visible) open();
      for (const [name, topic] of topics) {
        topic.revision = null;
        send(next ? subscribeMessage(name, topic) : { type: 'unsubscribe', topic: name });
      }
    },
    /** Tries again at once after the reconnects ran out. */
    reconnect() {
      if (retryTimer !== null) timers.clear(retryTimer);
      retryTimer = null;
      attempts = 0;
      if (status === 'live') {
        for (const name of topics.keys()) send({ type: 'resync', topic: name });
      } else if (topics.size > 0) open();
    },
    status: () => status,
    onStatus(listener: (status: LiveStatus) => void) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    /** How many connections this client has opened in its life, for tests that count them. */
    connectionsOpened: () => opened,
  };
}

type LiveClient = ReturnType<typeof createLiveClient>;

/** The WebSocket address of `GET /v1/live` on an API origin; an empty origin is this page's own. */
export function liveSocketUrl(apiOrigin: string, page: { protocol: string; host: string }): string {
  const base = apiOrigin.replace(/\/$/, '') || `${page.protocol}//${page.host}`;
  return `${base.replace(/^http/, 'ws')}/v1/live`;
}

/**
 * The real transport: a WebSocket of JSON text frames to `GET /v1/live`. The browser calls only INVICTUS's own API
 * origin. The server's `hello` says the stream is ready; every frame is checked against its shape and one that does
 * not match is dropped.
 */
export const webSocketTransport =
  (url: string, open: (url: string) => WebSocket = (address) => new WebSocket(address)): LiveTransportFactory =>
  ({ onOpen, onMessage, onClose }) => {
    const socket = open(url);
    socket.onmessage = (event: MessageEvent<unknown>) => {
      let data: unknown;
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : null;
      } catch {
        return;
      }
      const parsed = liveServerMessageSchema.safeParse(data);
      if (!parsed.success) return;
      if (parsed.data.type === 'hello') onOpen();
      else onMessage(parsed.data);
    };
    socket.onclose = () => onClose();
    socket.onerror = () => socket.close();
    return {
      send: (message) => socket.send(JSON.stringify(message)),
      close: () => socket.close(),
    };
  };

let shared: LiveClient | null = null;
/** The one live client of this tab. */
export const liveClient = () => {
  const transport: LiveTransportFactory = (handlers) => {
    let closed = false;
    let active: LiveTransport | undefined;
    // Behind the build's own mock switch, which the bundler folds away: a build without the mock has no mock module.
    const mock =
      process.env.NEXT_PUBLIC_MOCK_MODE !== 'false'
        ? import('../../mocks/browser/client.ts')
        : Promise.reject(new Error('The mock transport needs the mock.'));
    void mock
      .then(({ mockLiveTransport }) => {
        if (!closed) active = mockLiveTransport(handlers);
      })
      .catch(handlers.onClose);
    return {
      send: (message) => active?.send(message),
      close: () => {
        closed = true;
        active?.close();
      },
    };
  };
  shared ??= createLiveClient(
    process.env.NEXT_PUBLIC_MOCK_MODE === 'false'
      ? webSocketTransport(liveSocketUrl(process.env.NEXT_PUBLIC_API_ORIGIN ?? '', window.location))
      : transport,
  );
  return shared;
};

/**
 * Collects items and hands them over together once per animation frame, so a burst of deltas is one write to the cache
 * and one render, however many arrive. `schedule` is `requestAnimationFrame` in the browser; a hidden tab runs no
 * frames, which is why its topics are unsubscribed instead (`setVisible`).
 */
export function createFrameBatch<T>(
  flush: (items: T[]) => void,
  schedule: (run: () => void) => number = (run) => window.requestAnimationFrame(run),
  cancel: (id: number) => void = (id) => window.cancelAnimationFrame(id),
) {
  let items: T[] = [];
  let frame: number | null = null;
  return {
    push(item: T) {
      items.push(item);
      frame ??= schedule(() => {
        frame = null;
        const batch = items;
        items = [];
        flush(batch);
      });
    },
    /** Drops what is waiting, for a snapshot that replaces it. */
    clear() {
      items = [];
      if (frame !== null) cancel(frame);
      frame = null;
    },
  };
}
