// The live stream of the mock API (draft protocol, `pool-live.ts` in the schemas). The real API holds a WebSocket; the
// mock speaks server-sent events on `GET /v1/live` and takes the client's messages as `POST /v1/live/{connection}`,
// because no approved package gives this server a WebSocket and the Next.js rewrite would not pass one through. The
// hub decides what to send; the HTTP adapter at the bottom only writes it.
import {
  type CandleInterval,
  LIVE_SUBSCRIPTION_LIMIT,
  type LiveServerMessage,
  liveClientMessageSchema,
  liveServerMessageSchema,
} from '@/internal/schemas/public';
import { liveDelta, liveSnapshot } from '../data/pool-market.ts';
import type { PoolDefinition } from '../data/pools.ts';
import { findPool, traitsOf } from './pool.ts';
import type { Scenario } from './pools.ts';

/** Connections the mock holds at once; one more is refused. The real limit is 5 per IP (D44). */
const CONNECTION_LIMIT = 64;
/** In the `live-drops` scenario, every revision that is a multiple of this is lost on the way. */
export const DROP_EVERY = 7;

type Subscription = { pool: PoolDefinition; interval: CandleInterval; revision: number; sentAt: number };
type Connection = {
  write: (message: LiveServerMessage) => void;
  end: () => void;
  topics: Map<string, Subscription>;
};

export function createLiveHub(market: readonly PoolDefinition[], scenario: () => Scenario, startedAt: number) {
  const connections = new Map<string, Connection>();
  const send = (connection: Connection, message: LiveServerMessage) =>
    connection.write(liveServerMessageSchema.parse(message));
  const snapshotOf = (topic: string, sub: Subscription, now: number) =>
    liveSnapshot(sub.pool, topic, sub.interval, now, sub.revision, traitsOf(scenario()), startedAt);

  return {
    connections,
    /** Whether a new connection would be taken: not when the mock is full or the scenario is that the stream is down. */
    accepting: () => scenario() !== 'live-down' && connections.size < CONNECTION_LIMIT,
    /** A new connection; its first message is its name. */
    open(write: Connection['write'], end: Connection['end']): string {
      const id = crypto.randomUUID();
      const connection = { write, end, topics: new Map() };
      connections.set(id, connection);
      send(connection, { type: 'hello', connection: id });
      return id;
    },
    close(id: string) {
      connections.delete(id);
    },
    /** One message of the client. The answer is the HTTP status of the `POST`. */
    receive(id: string, body: unknown, now: number): number {
      const connection = connections.get(id);
      if (!connection) return 404;
      const parsed = liveClientMessageSchema.safeParse(body);
      if (!parsed.success) return 400;
      const message = parsed.data;
      if (message.type === 'unsubscribe') {
        connection.topics.delete(message.topic);
        return 202;
      }
      if (message.type === 'resync') {
        const sub = connection.topics.get(message.topic);
        if (!sub) return 404;
        sub.sentAt = now;
        send(connection, snapshotOf(message.topic, sub, now));
        return 202;
      }
      const existing = connection.topics.get(message.topic);
      if (!existing && connection.topics.size >= LIVE_SUBSCRIPTION_LIMIT) {
        send(connection, { type: 'error', topic: message.topic, code: 'too_many', message: 'Too many subscriptions.' });
        return 429;
      }
      const found = findPool(market, message.topic.split('/').slice(1));
      if (!found) {
        send(connection, { type: 'error', topic: message.topic, code: 'not_found', message: 'No such pool.' });
        return 404;
      }
      const sub = {
        pool: found.pool,
        interval: message.interval,
        revision: (existing?.revision ?? 0) + 1,
        sentAt: now,
      };
      connection.topics.set(message.topic, sub);
      send(connection, snapshotOf(message.topic, sub, now));
      return 202;
    },
    /** One tick of the market: each subscription gets the delta since it was last sent, when there is one. */
    tick(now: number) {
      if (scenario() === 'live-down') {
        // The stream goes down: every connection ends, and the clients find out as they would from a dropped socket.
        for (const [id, connection] of connections) {
          connections.delete(id);
          connection.end();
        }
        return;
      }
      const traits = traitsOf(scenario());
      for (const connection of connections.values())
        for (const [topic, sub] of connection.topics) {
          const delta = liveDelta(sub.pool, topic, sub.interval, sub.sentAt, now, sub.revision + 1, traits, startedAt);
          if (!delta) continue;
          sub.revision += 1;
          sub.sentAt = now;
          // The revision is spent either way: a lost delta leaves a gap the client must notice.
          if (scenario() === 'live-drops' && sub.revision % DROP_EVERY === 0) continue;
          send(connection, delta);
        }
    },
  };
}

export type LiveHub = ReturnType<typeof createLiveHub>;
