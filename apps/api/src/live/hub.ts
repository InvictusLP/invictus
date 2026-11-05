import { type CandleInterval, chainSlug } from '@invictus/contracts';
import {
  type InvictusEnv,
  poolTopicMessage,
  sessionRevokedChannel,
  tokenPriceTopicPayload,
  topicChannel,
} from '@invictus/contracts/internal';
import { chainIdOf } from '@invictus/core';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type { ApiSettings } from '../settings.ts';
import type { Attention } from './attention.ts';
import type { Patch } from './patch.ts';
import { livePort } from './port.ts';
import { heightOf, readSnapshot, type Snapshot } from './snapshot.ts';
import { createStream, type Dirty, ingest, join, resnapshot, type Stream, tick, type Watcher } from './tick.ts';
import { poolPriceUsd, readTokenPrice, type UsdInputs, type UsdModel } from './usd.ts';

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Why a topic could not start. */
export type HubError = 'not_found' | 'unavailable';

/** What a process does when a session is revoked, and when it may have missed a revocation. */
export type RevocationListener = {
  readonly revoked: (sessionHash: string) => void;
  /** The subscriber connection was lost and came back: revocations in between may be missed. */
  readonly reset: () => void;
};

/** A watcher's hold on a topic. */
export type Subscription = {
  /** Reads the topic's warm state again and gives every watcher of it a snapshot. */
  readonly resync: () => Promise<void>;
  readonly release: () => void;
};

type Held = { readonly stream: Stream; event: bigint; read: bigint };
type Topic = {
  readonly name: string;
  channel: string;
  poolId: string;
  /** The topic could not start; nobody holds it. */
  failed: boolean;
  watchers: number;
  /** Repeats the pool's hot heartbeat while somebody watches it. */
  beat: NodeJS.Timeout | undefined;
  /** Bumped each time the watchers fall to zero, so a release in the queue knows whether it is still due. */
  idle: number;
  ready: Promise<void>;
  readonly held: Map<CandleInterval, Promise<Held>>;
  readonly live: Map<CandleInterval, Held>;
  /** What the pool's USD price is made of: the model of its tokens and the last inputs seen, each with its revision. */
  readonly usd: {
    model: UsdModel | undefined;
    channel: string | undefined;
    inputs: UsdInputs;
    eventRev: bigint;
    quoteRev: number;
  };
};

export type HubOptions = {
  readonly redis: Redis;
  readonly env: InvictusEnv;
  readonly settings: () => ApiSettings['api.live'];
  readonly now: () => number;
  /** The pool id a topic names, or undefined when no stored pool does. */
  readonly resolve: (topic: string) => Promise<string | undefined>;
  /** What values a pool in US dollars; undefined for a pool that cannot be valued. */
  readonly model: (poolId: string) => Promise<UsdModel | undefined>;
  /** Holds a viewed pool hot; promotion marks its groups due. */
  readonly attention: Pick<Attention, 'heartbeatHot' | 'heartbeatMs'>;
  readonly log: FastifyBaseLogger;
};

/**
 * Holds, per topic a socket of this process watches, one Redis subscription and the latest state, and fans deltas out
 * on one timer. A subscription is released `releaseAfterMs` after its last watcher; a lost connection to Redis, which
 * may have lost deltas, gives every watcher a snapshot.
 */
export function createHub(options: HubOptions) {
  const { redis, env, settings, now, resolve, model, attention, log } = options;
  const port = livePort(redis);
  const topics = new Map<string, Topic>();
  const byChannel = new Map<string, Topic>();
  /** The topics each quote token's price channel feeds: one Redis subscription per token, however many pools. */
  const byToken = new Map<string, Set<Topic>>();
  const dirty: Dirty = new Set();
  const revocations = new Set<RevocationListener>();
  let watching: Promise<void> | undefined;
  const revokedChannel = sessionRevokedChannel(env);
  /** Topics in the order their last watcher left, each due `releaseAfterMs` later: one delay, so no heap. */
  const releases: { topic: Topic; idle: number; due: number }[] = [];
  let count = 0;
  let connected = false;

  const seconds = () => Math.floor(now() / 1000);

  function patchOf(held: Held, payload: ReturnType<typeof poolTopicMessage.parse>): Patch | undefined {
    // The swaps and the candle reach the wire in the next change.
    if (payload.writer === 'swaps' || payload.writer === 'candle' || payload.writer === 'reset') return undefined;
    if (payload.writer === 'read') {
      const readRev = BigInt(payload.readRev);
      if (readRev < held.read) return undefined;
      held.read = readRev;
      return undefined;
    }
    const rev = BigInt(payload.rev);
    if (rev <= held.event) return undefined;
    held.event = rev;
    return 'liquidity' in payload.fields ? { asOf: seconds(), liquidityRevision: heightOf(rev) } : undefined;
  }

  const usdOf = (topic: Topic) => poolPriceUsd(topic.usd.model, topic.usd.inputs, settings().usdPlaces);

  /** Gives every watcher of the topic its current USD price, at the next tick. */
  function pushUsd(topic: Topic) {
    const patch: Patch = { asOf: seconds(), priceUsd: usdOf(topic) };
    for (const held of topic.live.values()) ingest(held.stream, dirty, patch);
  }

  /** Takes the state a snapshot read, unless a delta already moved past it. */
  async function absorb(topic: Topic, snapshot: Snapshot) {
    const { usd } = topic;
    if (snapshot.event >= usd.eventRev) {
      usd.eventRev = snapshot.event;
      usd.inputs.sqrtPrice = snapshot.sqrtPrice;
    }
    if (!usd.model) return;
    const seen = usd.quoteRev;
    const read = await readTokenPrice(redis, env, usd.model.quoteToken);
    // A price message that arrived during the read is newer than the stored value the read returned.
    if (usd.quoteRev === seen) usd.inputs.quote = read;
  }

  async function reload(topic: Topic, interval: CandleInterval, held: Held): Promise<boolean> {
    const snapshot = await readSnapshot(port, env, topic.poolId, interval, seconds());
    if (!snapshot) return false;
    await absorb(topic, snapshot);
    held.event = snapshot.event;
    held.read = snapshot.read;
    resnapshot(held.stream, { ...snapshot.state, priceUsd: usdOf(topic) }, snapshot.asOf);
    return true;
  }

  async function resyncAll() {
    for (const topic of topics.values())
      for (const [interval, held] of topic.live)
        await reload(topic, interval, held).catch((error: unknown) => log.error({ err: error }, 'live resync failed'));
  }

  let live: { readonly subscriber: Redis; readonly timer: NodeJS.Timeout } | undefined;
  /** The subscriber connection and the tick timer start with the first topic, so an idle process holds neither. */
  function started() {
    if (live) return live;
    const subscriber = redis.duplicate();
    subscriber.on('error', (error) => log.error({ err: error }, 'live subscriber error'));
    subscriber.on('message', (channel: string, text: string) => {
      if (channel === revokedChannel) {
        for (const listener of revocations) listener.revoked(text);
        return;
      }
      const priced = byToken.get(channel);
      if (priced) {
        const price = tokenPriceTopicPayload.safeParse(parseJson(text));
        if (!price.success) return log.warn({ channel }, 'live token price refused');
        for (const topic of priced) {
          if (price.data.rev <= topic.usd.quoteRev) continue;
          topic.usd.quoteRev = price.data.rev;
          topic.usd.inputs.quote = price.data.price;
          pushUsd(topic);
        }
        return;
      }
      const topic = byChannel.get(channel);
      if (!topic) return;
      const payload = poolTopicMessage.safeParse(parseJson(text));
      if (!payload.success) return log.warn({ channel }, 'live delta refused');
      if (
        payload.data.writer === 'event' &&
        'sqrtPrice' in payload.data.fields &&
        BigInt(payload.data.rev) > topic.usd.eventRev
      ) {
        topic.usd.eventRev = BigInt(payload.data.rev);
        topic.usd.inputs.sqrtPrice = payload.data.fields.sqrtPrice;
        pushUsd(topic);
      }
      for (const held of topic.live.values()) {
        const patch = patchOf(held, payload.data);
        if (patch) ingest(held.stream, dirty, patch);
      }
    });

    subscriber.on('ready', () => {
      if (!connected) {
        connected = true;
        return;
      }
      // Deltas published while the connection was down are lost: subscribe again, then read every topic's state.
      const channels = [...byChannel.keys(), ...byToken.keys(), ...(revocations.size > 0 ? [revokedChannel] : [])];
      const again = channels.length > 0 ? subscriber.subscribe(...channels) : Promise.resolve();
      for (const listener of revocations) listener.reset();
      again.then(resyncAll).catch((error: unknown) => log.error({ err: error }, 'live resubscribe failed'));
    });

    const timer = setInterval(() => {
      count += 1;
      tick(dirty, count, settings().hiddenEveryTicks);
      expire();
    }, settings().tickMs);
    timer.unref();
    live = { subscriber, timer };
    return live;
  }

  function open(name: string): Topic {
    const topic: Topic = {
      name,
      channel: '',
      poolId: '',
      failed: false,
      watchers: 0,
      beat: undefined,
      idle: 0,
      held: new Map(),
      live: new Map(),
      usd: {
        model: undefined,
        channel: undefined,
        inputs: { sqrtPrice: undefined, quote: undefined },
        eventRev: 0n,
        quoteRev: -1,
      },
      ready: Promise.resolve(),
    };
    const ready = (async () => {
      const poolId = await resolve(name);
      if (poolId === undefined) throw new Error('not_found');
      topic.poolId = poolId;
      topic.channel = topicChannel(env, `pool/${poolId}`);
      byChannel.set(topic.channel, topic);
      topic.usd.model = await model(poolId);
      if (topic.usd.model) {
        topic.usd.channel = topicChannel(env, `token/${topic.usd.model.quoteToken}`);
        byToken.set(topic.usd.channel, (byToken.get(topic.usd.channel) ?? new Set()).add(topic));
      }
      await started().subscriber.subscribe(topic.channel, ...(topic.usd.channel ? [topic.usd.channel] : []));
    })();
    ready.catch(() => {
      topic.failed = true;
      topics.delete(name);
      byChannel.delete(topic.channel);
      forget(topic);
    });
    topic.ready = ready;
    topics.set(name, topic);
    return topic;
  }

  function heldFor(topic: Topic, interval: CandleInterval): Promise<Held> {
    let held = topic.held.get(interval);
    if (!held) {
      held = (async () => {
        const snapshot = await readSnapshot(port, env, topic.poolId, interval, seconds());
        if (!snapshot) throw new Error('unavailable');
        await absorb(topic, snapshot);
        const made: Held = {
          stream: createStream(topic.name, { ...snapshot.state, priceUsd: usdOf(topic) }, snapshot.asOf),
          event: snapshot.event,
          read: snapshot.read,
        };
        topic.live.set(interval, made);
        return made;
      })();
      topic.held.set(interval, held);
      held.catch(() => topic.held.delete(interval));
    }
    return held;
  }

  /** Removes the topic from its token's feed; returns the token channel when no topic is left on it. */
  function forget(topic: Topic): string | undefined {
    const { channel } = topic.usd;
    const feed = channel ? byToken.get(channel) : undefined;
    feed?.delete(topic);
    if (!channel || !feed || feed.size > 0) return undefined;
    byToken.delete(channel);
    return channel;
  }

  function drop(topic: Topic) {
    topics.delete(topic.name);
    byChannel.delete(topic.channel);
    for (const held of topic.live.values()) dirty.delete(held.stream);
  }

  /** Holds the pool hot now and every `heartbeatMs` until nobody watches it; a failed heartbeat is logged, never thrown. */
  function beat(topic: Topic) {
    if (topic.beat || topic.failed) return;
    const [, chain] = topic.name.split('/');
    const send = () =>
      attention
        .heartbeatHot(chainIdOf(chainSlug.parse(chain)), topic.poolId)
        .catch((error: unknown) => log.error({ err: error }, 'attention heartbeat failed'));
    void send();
    topic.beat = setInterval(() => void send(), attention.heartbeatMs());
    topic.beat.unref();
  }

  function leave(topic: Topic) {
    topic.watchers -= 1;
    if (topic.watchers > 0 || topic.failed) return;
    clearInterval(topic.beat);
    topic.beat = undefined;
    topic.idle += 1;
    releases.push({ topic, idle: topic.idle, due: now() + settings().releaseAfterMs });
  }

  /** Starts `watcher` on `topic` at `interval`: its snapshot, then its deltas. */
  async function subscribe(name: string, interval: CandleInterval, watcher: Watcher): Promise<Subscription | HubError> {
    const topic = topics.get(name) ?? open(name);
    topic.watchers += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      for (const held of topic.live.values()) {
        held.stream.watchers.delete(watcher);
        held.stream.joining.delete(watcher);
      }
      leave(topic);
    };
    try {
      await topic.ready;
      const held = await heldFor(topic, interval);
      if (released) return 'unavailable';
      join(held.stream, dirty, watcher);
      beat(topic);
      return { release, resync: () => reload(topic, interval, held).then(() => undefined) };
    } catch (error) {
      release();
      return error instanceof Error && error.message === 'not_found' ? 'not_found' : 'unavailable';
    }
  }

  function expire() {
    const at = now();
    while (releases[0] && releases[0].due <= at) {
      const { topic, idle } = releases.shift() as (typeof releases)[number];
      if (topic.watchers > 0 || topic.idle !== idle) continue;
      drop(topic);
      const idleToken = forget(topic);
      started()
        .subscriber.unsubscribe(topic.channel, ...(idleToken ? [idleToken] : []))
        .catch((error: unknown) => log.error({ err: error }, 'unsubscribe failed'));
    }
  }

  return {
    subscribe,
    /**
     * Calls `listener` when a session is revoked, once the subscription is in place, and resolves to the function that
     * stops it. The last listener to stop unsubscribes the channel. Rejects when the subscription fails, so a caller
     * does not rely on a watch that is not there.
     */
    watchRevocations: async (listener: RevocationListener): Promise<() => void> => {
      revocations.add(listener);
      watching ??= started()
        .subscriber.subscribe(revokedChannel)
        .then(() => undefined)
        .catch((error: unknown) => {
          watching = undefined;
          throw error;
        });
      try {
        await watching;
      } catch (error) {
        revocations.delete(listener);
        throw error;
      }
      return () => {
        revocations.delete(listener);
        if (revocations.size > 0) return;
        watching = undefined;
        started()
          .subscriber.unsubscribe(revokedChannel)
          .catch((error: unknown) => log.error({ err: error }, 'revocation unsubscribe failed'));
      };
    },
    /** Whether Redis holds a revocation tombstone for the session. */
    isRevoked: async (sessionHash: string): Promise<boolean> =>
      (await redis.hexists(`${env}:session:${sessionHash}`, 'revoked')) === 1,
    /** The number of Redis subscriptions held, for tests and metrics. */
    subscriptions: () => byChannel.size,
    close: async () => {
      for (const topic of topics.values()) clearInterval(topic.beat);
      if (!live) return;
      clearInterval(live.timer);
      await live.subscriber.quit().catch(() => live?.subscriber.disconnect());
    },
  };
}

export type Hub = ReturnType<typeof createHub>;
