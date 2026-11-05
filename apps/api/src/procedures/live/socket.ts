import websocket from '@fastify/websocket';
import { type ContractOperation, LIVE_SUBSCRIPTION_LIMIT, type LiveClientMessage } from '@invictus/contracts';
import type { Clock } from '@invictus/observability';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { sessionHashOf } from '../../http/gate.ts';
import { AppError } from '../../http/problem.ts';
import { CLOSE, type Connection, runConnection } from '../../live/connection.ts';
import type { Hub, Subscription } from '../../live/hub.ts';
import type { ApiSettings } from '../../settings.ts';

export type LiveOptions = {
  readonly operation: ContractOperation;
  /** The only origin a socket may be opened from. */
  readonly webOrigin: string;
  readonly settings: () => ApiSettings['api.live'];
  readonly clock: Clock;
  readonly hub: Hub;
};

/** Sockets are counted per principal when signed in, else per address. */
const callerOf = ({ caller, ip }: FastifyRequest): string =>
  caller.kind === 'session' ? `principal:${caller.principal}` : `ip:${ip}`;

/**
 * Serves `streamLiveEvents`: the upgrade is refused from a foreign Origin; the gate has already resolved the caller
 * and spent its rate-limit cost. Frames are capped at `maxFrameBytes` before they are read, and compression is off, so
 * a socket's memory is bounded by its settings. Closing the server closes every socket with 1001.
 */
export async function registerLive(app: FastifyInstance, options: LiveOptions): Promise<void> {
  const { operation, webOrigin, settings, clock, hub } = options;
  const open = new Map<string, Set<Connection>>();
  let total = 0;
  /** The sockets of each signed-in session, by the hash the session is stored under. */
  const sessions = new Map<string, Set<Connection>>();
  const endSession = (hash: string, code: number = CLOSE.policy, reason = 'session ended') => {
    for (const connection of sessions.get(hash) ?? []) connection.close(code, reason);
  };
  // Watching starts with the first signed-in socket and ends with the last. After a lost connection to Redis a
  // revocation may have been missed, so each session is checked against its tombstone.
  let watching: Promise<() => void> | undefined;
  const watch = (): Promise<() => void> => {
    watching ??= hub
      .watchRevocations({
        revoked: endSession,
        reset: () => {
          for (const hash of sessions.keys()) void check(hash, app.log);
        },
      })
      .catch((error: unknown) => {
        watching = undefined;
        throw error;
      });
    return watching;
  };
  const stopWatching = () => {
    const stop = watching;
    watching = undefined;
    stop?.then((end) => end()).catch(() => undefined);
  };
  // The subscription is in place before the tombstone is read, so a revocation cannot fall between the two. A check that
  // cannot be made proves nothing: the session's sockets close, and the client reconnects to be checked again.
  const check = async (hash: string, log: FastifyBaseLogger) => {
    if (!sessions.has(hash)) return;
    try {
      await watch();
      if ((await hub.isRevoked(hash)) && sessions.has(hash)) endSession(hash);
    } catch (error) {
      log.error({ err: error }, 'session check failed');
      endSession(hash, CLOSE.tooSlow, 'try again later');
    }
  };
  app.addHook('preClose', async () => {
    for (const connections of open.values())
      for (const connection of connections) connection.close(CLOSE.goingAway, 'server stopping');
  });
  app.addHook('onClose', () => {
    stopWatching();
    return hub.close();
  });
  await app.register(websocket, {
    options: { maxPayload: settings().maxFrameBytes, perMessageDeflate: false },
  });
  app.get(
    operation.path,
    {
      websocket: true,
      config: { operationId: operation.operationId },
      onRequest: async (request) => {
        if (request.headers.origin !== webOrigin) throw new AppError(403, 'cross_site', 'Cross-site request refused');
      },
    },
    (socket, request) => {
      if (total >= settings().maxSockets) return socket.close(CLOSE.tooSlow, 'try again later');
      const key = callerOf(request);
      const mine = open.get(key) ?? new Set<Connection>();
      if (mine.size >= settings().maxSocketsPerCaller) return socket.close(CLOSE.policy, 'too many sockets');
      open.set(key, mine);
      const hash = request.caller.kind === 'session' ? sessionHashOf(request.headers.cookie) : undefined;
      const subscriptions = new Map<string, Subscription>();
      let closed = false;
      // One message at a time, so a subscribe and the resync after it cannot overtake each other.
      let queue: Promise<void> = Promise.resolve();
      const handle = async (message: LiveClientMessage, self: Connection) => {
        const { topic } = message;
        const held = subscriptions.get(topic);
        if (message.type === 'unsubscribe') {
          held?.release();
          subscriptions.delete(topic);
        } else if (message.type === 'resync') {
          if (held) await held.resync();
          else self.send({ type: 'error', topic, code: 'not_subscribed', message: 'The topic is not subscribed' });
        } else {
          if (!held && subscriptions.size >= LIVE_SUBSCRIPTION_LIMIT)
            return self.send({ type: 'error', topic, code: 'too_many_topics', message: 'Too many topics' });
          held?.release();
          subscriptions.delete(topic);
          const watcher = { seq: 0, visible: message.visible, send: self.sendText };
          const result = await hub.subscribe(topic, message.interval, watcher);
          if (typeof result === 'string') {
            const text = result === 'not_found' ? 'No such pool' : 'No live state for this pool yet';
            self.send({ type: 'error', topic, code: result, message: text });
          } else if (closed) result.release();
          else subscriptions.set(topic, result);
        }
      };
      const connection = runConnection(socket, {
        settings,
        now: clock.now,
        onMessage: (message, self) => {
          queue = queue
            .then(() => handle(message, self))
            .catch((error: unknown) => {
              request.log.error({ err: error }, 'live message failed');
              self.send({ type: 'error', topic: message.topic, code: 'unavailable', message: 'Try again' });
            });
        },
        onClose: () => {
          closed = true;
          queue.then(() => {
            for (const held of subscriptions.values()) held.release();
            subscriptions.clear();
          });
          const same = hash ? sessions.get(hash) : undefined;
          same?.delete(connection);
          if (hash && same?.size === 0) sessions.delete(hash);
          if (sessions.size === 0) stopWatching();
          mine.delete(connection);
          total -= 1;
          if (mine.size === 0) open.delete(key);
        },
      });
      mine.add(connection);
      if (hash) {
        const same = sessions.get(hash) ?? new Set<Connection>();
        same.add(connection);
        sessions.set(hash, same);
        // A revocation published before the subscription was ready is not seen: read the tombstone once.
        void check(hash, request.log);
      }
      total += 1;
    },
  );
}
