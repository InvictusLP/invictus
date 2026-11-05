import type { CandleInterval } from '@invictus/contracts';
import { type InvictusEnv, poolTopicMessage, sessionRevokedChannel, topicChannel } from '@invictus/contracts/internal';
import type { LivePort } from '@invictus/data';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type { ApiSettings } from '../settings.ts';
import type { Patch } from './patch.ts';
import { after, heightOf, parseJson, readSnapshot } from './snapshot.ts';
import { createStream, type Dirty, ingest, join, resnapshot, type Stream, tick, type Watcher } from './tick.ts';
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
  /** Reads the topic's warm state again and gives every watcher of it a snapshot. */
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
  /** Bumped each time the watchers fall to zero, so a release in the queue knows whether it is still due. */
  idle: number;
  ready: Promise<void>;
  readonly held: Map<CandleInterval, Promise<Held>>;
  readonly live: Map<CandleInterval, Held>;
};

export type HubOptions = {
  readonly redis: Redis;
  readonly env: InvictusEnv;
  readonly settings: () => ApiSettings['api.live'];
  readonly now: () => number;
  /** The pool a topic names with what maps its figures onto the wire, or undefined when no stored pool does. */
  readonly resolve: (topic: string) => Promise<Profile | undefined>;
  readonly log: FastifyBaseLogger;
};

/**
 * Holds, per topic a socket of this process watches, one Redis subscription and the latest state, and fans deltas out
 * on one timer. A subscription is released `releaseAfterMs` after its last watcher; a lost connection to Redis, which
 * may have lost deltas, gives every watcher a snapshot.
 */
export function createHub(options: HubOptions) {
  const { redis, env, settings, now, resolve, log } = options;
  const port: LivePort = {
    run: (script, keys, args) => redis.eval(script, keys.length, ...keys, ...args),
    command: (words) => redis.call(words[0] as string, ...words.slice(1)),
  };
  const topics = new Map<string, Topic>();
  const byChannel = new Map<string, Topic>();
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

  async function reload(topic: Topic, interval: CandleInterval, held: Held): Promise<boolean> {
    const snapshot = await readSnapshot(port, env, topic.profile as Profile, interval, seconds());
    if (!snapshot) return false;
    held.event = snapshot.event;
    held.read = snapshot.read;
    held.candle = snapshot.candle;
    held.swap = snapshot.swap;
    resnapshot(held.stream, snapshot.state, snapshot.asOf);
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
      const missingCandle = { time: seconds(), kind: 'missing', coverage: 'missing', reason: 'no-data' } as const;
      resnapshot(held.stream, { ...held.stream.state, swaps: [], candle: missingCandle }, seconds());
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
      const topic = byChannel.get(channel);
      if (!topic) return;
      const payload = poolTopicMessage.safeParse(parseJson(text));
      if (!payload.success) return log.warn({ channel }, 'live delta refused');
      const { profile } = topic;
      if (!profile) return;
      if (payload.data.writer === 'reset') {
        reset(topic).catch((error: unknown) => log.error({ err: error }, 'live reset failed'));
        return;
      }
      for (const [interval, held] of topic.live) {
        const patch = patchOf(held, interval, profile, payload.data);
        if (patch) ingest(held.stream, dirty, patch);
      }
    });

    subscriber.on('ready', () => {
      if (!connected) {
        connected = true;
        return;
      }
      // Deltas published while the connection was down are lost: subscribe again, then read every topic's state.
      const channels = [...byChannel.keys(), ...(revocations.size > 0 ? [revokedChannel] : [])];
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
      idle: 0,
      held: new Map(),
      live: new Map(),
      ready: Promise.resolve(),
    };
    const ready = (async () => {
      const profile = await resolve(name);
      if (profile === undefined) throw new Error('not_found');
      topic.profile = profile;
      topic.channel = topicChannel(env, `pool/${profile.poolId}`);
      byChannel.set(topic.channel, topic);
      await started().subscriber.subscribe(topic.channel);
    })();
    ready.catch(() => {
      topic.failed = true;
      topics.delete(name);
      byChannel.delete(topic.channel);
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
        const made: Held = {
          stream: createStream(topic.name, snapshot.state, snapshot.asOf),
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

  function drop(topic: Topic) {
    topics.delete(topic.name);
    byChannel.delete(topic.channel);
    for (const held of topic.live.values()) dirty.delete(held.stream);
  }

  function leave(topic: Topic) {
    topic.watchers -= 1;
    if (topic.watchers > 0 || topic.failed) return;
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
      started()
        .subscriber.unsubscribe(topic.channel)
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
      if (!live) return;
      clearInterval(live.timer);
      await live.subscriber.quit().catch(() => live?.subscriber.disconnect());
    },
  };
}

export type Hub = ReturnType<typeof createHub>;
