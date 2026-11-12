import { type CandleInterval, chainSlug } from '@invictus/contracts';
import {
  type InvictusEnv,
  poolTopicMessage,
  sessionRevokedChannel,
  tokenPriceTopicPayload,
  topicChannel,
} from '@invictus/contracts/internal';
import { chainIdOf } from '@invictus/core';
import { livePort } from '@invictus/data';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type { ApiSettings } from '../settings.ts';
import type { Attention } from './attention.ts';
import type { Patch } from './patch.ts';
import { after, heightOf, parseJson, readSnapshot, type Snapshot } from './snapshot.ts';
import { createStream, type Dirty, ingest, join, resnapshot, type Stream, tick, type Watcher } from './tick.ts';
import { poolPriceUsd, readTokenPrice, type UsdInputs, type UsdModel } from './usd.ts';
import { type Profile, wireCandle, wireSwap } from './wire.ts';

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
  /** Gives this watcher a snapshot of the topic's current held state. */
  readonly resync: () => Promise<void>;
  readonly release: () => void;
};

type Held = {
  readonly stream: Stream;
  event: bigint;
  read: bigint;
  /** The revision of the candle held, and the id of the newest swap held: what a message must be past to count. */
  candle: bigint;
  swap: string | undefined;
};
type Topic = {
  readonly name: string;
  channel: string;
  profile: Profile | undefined;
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
  /** The pool a topic names with what maps its figures onto the wire, or undefined when no stored pool does. */
  readonly resolve: (topic: string) => Promise<Profile | undefined>;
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
  /** Every caller spelling of a resolved pool shares ownership of its channel. */
  const byChannel = new Map<string, Set<Topic>>();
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

  function patchOf(
    held: Held,
    interval: CandleInterval,
    profile: Profile,
    payload: ReturnType<typeof poolTopicMessage.parse>,
  ): Patch | undefined {
    if (payload.writer === 'reset') return undefined;
    if (payload.writer === 'swaps') {
      // The swaps come newest first; one the snapshot already holds is not shown twice.
      const fresh = payload.swaps.filter((swap) => held.swap === undefined || after(swap.id, held.swap));
      const newest = fresh[0];
      if (!newest) return undefined;
      held.swap = newest.id;
      const swaps = fresh.flatMap((swap) => wireSwap(swap, profile) ?? []);
      return swaps.length > 0 ? { asOf: seconds(), swaps } : undefined;
    }
    if (payload.writer === 'candle') {
      const candleRev = BigInt(payload.rev);
      if (payload.candle.interval !== interval || candleRev <= held.candle) return undefined;
      held.candle = candleRev;
      return { asOf: seconds(), candle: wireCandle(payload.candle, profile) };
    }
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
    const snapshot = await readSnapshot(port, env, topic.profile as Profile, interval, seconds());
    if (!snapshot) return false;
    await absorb(topic, snapshot);
    held.event = snapshot.event;
    held.read = snapshot.read;
    held.candle = snapshot.candle;
    held.swap = snapshot.swap;
    resnapshot(held.stream, { ...snapshot.state, priceUsd: usdOf(topic) }, snapshot.asOf);
    return true;
  }

  /**
   * A reorg dropped swaps and candles: every watcher gets the state read again. A pool the reorg left with nothing warm
   * starts from nothing, so no swap or candle of the orphaned chain stays on a client.
   */
  async function reset(topic: Topic) {
    for (const [interval, held] of topic.live) {
      // A failed read is not an empty pool: that interval keeps its state, the others still reset.
      const read = await reload(topic, interval, held).catch((error: unknown) => {
        log.error({ err: error }, 'live reset failed');
        return true;
      });
      if (read) continue;
      held.event = held.read = held.candle = 0n;
      held.swap = undefined;
      // The warm fields went with the orphaned chain, so the price they gave goes too.
      topic.usd.eventRev = 0n;
      topic.usd.inputs.sqrtPrice = undefined;
      const missingCandle = { time: seconds(), kind: 'missing', coverage: 'missing', reason: 'no-data' } as const;
      resnapshot(
        held.stream,
        { ...held.stream.state, priceUsd: usdOf(topic), swaps: [], candle: missingCandle },
        seconds(),
      );
    }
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
      const destinations = byChannel.get(channel);
      if (!destinations) return;
      const payload = poolTopicMessage.safeParse(parseJson(text));
      if (!payload.success) return log.warn({ channel }, 'live delta refused');
      for (const topic of destinations) {
        const { profile } = topic;
        if (!profile) continue;
        if (payload.data.writer === 'reset') {
          reset(topic).catch((error: unknown) => log.error({ err: error }, 'live reset failed'));
          continue;
        }
        if (
          payload.data.writer === 'event' &&
          'sqrtPrice' in payload.data.fields &&
          BigInt(payload.data.rev) > topic.usd.eventRev
        ) {
          topic.usd.eventRev = BigInt(payload.data.rev);
          topic.usd.inputs.sqrtPrice = payload.data.fields.sqrtPrice;
          pushUsd(topic);
        }
        for (const [interval, held] of topic.live) {
          const patch = patchOf(held, interval, profile, payload.data);
          if (patch) ingest(held.stream, dirty, patch);
        }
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
      profile: undefined,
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
      const profile = await resolve(name);
      if (profile === undefined) throw new Error('not_found');
      topic.profile = profile;
      topic.channel = topicChannel(env, `pool/${profile.poolId}`);
      byChannel.set(topic.channel, (byChannel.get(topic.channel) ?? new Set()).add(topic));
      topic.usd.model = await model(profile.poolId);
      if (topic.usd.model) {
        topic.usd.channel = topicChannel(env, `token/${topic.usd.model.quoteToken}`);
        byToken.set(topic.usd.channel, (byToken.get(topic.usd.channel) ?? new Set()).add(topic));
      }
      await started().subscriber.subscribe(topic.channel, ...(topic.usd.channel ? [topic.usd.channel] : []));
    })();
    ready.catch(() => {
      topic.failed = true;
      topics.delete(name);
      unsubscribe(topic);
    });
    topic.ready = ready;
    topics.set(name, topic);
    return topic;
  }

  function heldFor(topic: Topic, interval: CandleInterval): Promise<Held> {
    let held = topic.held.get(interval);
    if (!held) {
      held = (async () => {
        const profile = topic.profile as Profile;
        const snapshot = await readSnapshot(port, env, profile, interval, seconds());
        if (!snapshot) throw new Error('unavailable');
        await absorb(topic, snapshot);
        const made: Held = {
          stream: createStream(topic.name, { ...snapshot.state, priceUsd: usdOf(topic) }, snapshot.asOf),
          event: snapshot.event,
          read: snapshot.read,
          candle: snapshot.candle,
          swap: snapshot.swap,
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

  /** Only the last topic of a resolved pool or token may release its Redis channel. */
  function unsubscribe(topic: Topic) {
    const feed = byChannel.get(topic.channel);
    feed?.delete(topic);
    const channels: string[] = [];
    if (feed?.size === 0) {
      byChannel.delete(topic.channel);
      channels.push(topic.channel);
    }
    const idleToken = forget(topic);
    if (idleToken) channels.push(idleToken);
    if (channels.length > 0 && live)
      live.subscriber
        .unsubscribe(...channels)
        .catch((error: unknown) => log.error({ err: error }, 'unsubscribe failed'));
  }

  function drop(topic: Topic) {
    topics.delete(topic.name);
    for (const held of topic.live.values()) dirty.delete(held.stream);
  }

  /** Holds the pool hot now and every `heartbeatMs` until nobody watches it; a failed heartbeat is logged, never thrown. */
  function beat(topic: Topic) {
    if (topic.beat || topic.failed) return;
    const [, chain] = topic.name.split('/');
    const send = () =>
      attention
        .heartbeatHot(chainIdOf(chainSlug.parse(chain)), (topic.profile as Profile).poolId)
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
      return {
        release,
        resync: async () => {
          if (!released) join(held.stream, dirty, watcher);
        },
      };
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
      unsubscribe(topic);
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
