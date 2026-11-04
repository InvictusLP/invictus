import websocket from '@fastify/websocket';
import type { ContractOperation } from '@invictus/contracts';
import type { Clock } from '@invictus/observability';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../http/problem.ts';
import { CLOSE, type Connection, runConnection } from '../../live/connection.ts';
import type { ApiSettings } from '../../settings.ts';

export type LiveOptions = {
  readonly operation: ContractOperation;
  /** The only origin a socket may be opened from. */
  readonly webOrigin: string;
  readonly settings: () => ApiSettings['api.live'];
  readonly clock: Clock;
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
  const { operation, webOrigin, settings, clock } = options;
  const open = new Map<string, Set<Connection>>();
  let total = 0;
  // Before the plugin's own preClose hook, which would end the sockets with no code.
  app.addHook('preClose', async () => {
    for (const connections of open.values())
      for (const connection of connections) connection.close(CLOSE.goingAway, 'server stopping');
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
      const connection = runConnection(socket, {
        settings,
        now: clock.now,
        // Subscriptions arrive with the hub; until then a topic is refused rather than silently ignored.
        onMessage: (message, self) =>
          self.send({
            type: 'error',
            topic: message.topic,
            code: 'unavailable',
            message: 'Live topics are not served yet',
          }),
        onClose: () => {
          mine.delete(connection);
          total -= 1;
          if (mine.size === 0) open.delete(key);
        },
      });
      mine.add(connection);
      total += 1;
    },
  );
}
