import helmet from '@fastify/helmet';
import { logSecurityEvent } from '@invictus/observability';
import Fastify, { type FastifyBaseLogger, type FastifyReply } from 'fastify';
import type { Maintainer } from './maintainers.ts';
import type { Whois } from './tailnet.ts';

export type ServerDeps = {
  readonly whois: Whois;
  readonly findMaintainer: (login: string) => Promise<Maintainer | null>;
  readonly ping: () => Promise<boolean>;
  readonly log: FastifyBaseLogger;
};

declare module 'fastify' {
  interface FastifyRequest {
    maintainer: Maintainer | null;
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROBES = new Set(['/livez', '/readyz']);

const refuse = (reply: FastifyReply, status: 403 | 503, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * The console's listener. Every request must come from a private-network peer that is a listed maintainer: who the peer
 * is comes from the private network daemon by the connection's own address, never from a header or a cookie, so a user
 * session or a forged forwarding header opens nothing. The probes answer on loopback only. Any failure refuses.
 */
export async function buildServer({ whois, findMaintainer, ping, log }: ServerDeps) {
  // `trustProxy` stays off: the connection's address is the only address.
  const app = Fastify({ loggerInstance: log, trustProxy: false, bodyLimit: 64 * 1024 });
  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"] } } });
  app.decorateRequest('maintainer', null);

  app.addHook('onRequest', async (request, reply) => {
    const { remoteAddress, remotePort } = request.socket;
    const path = request.url.split('?')[0] ?? '';
    if (PROBES.has(path) && remoteAddress && LOOPBACK.has(remoteAddress)) return;
    if (!remoteAddress || remotePort === undefined) return refuse(reply, 403, 'Forbidden');
    try {
      const peer = await whois(remoteAddress, remotePort);
      const maintainer = peer ? await findMaintainer(peer.login) : null;
      if (!maintainer) {
        logSecurityEvent(request.log, 'console_access', {
          outcome: 'refused',
          reason: peer ? 'not_a_maintainer' : 'not_on_tailnet',
        });
        return refuse(reply, 403, 'Forbidden');
      }
      request.maintainer = maintainer;
    } catch (error) {
      request.log.error({ err: error }, 'console access check failed');
      logSecurityEvent(request.log, 'console_access', { outcome: 'failed', reason: 'check_failed' });
      return refuse(reply, 503, 'Unavailable');
    }
  });

  app.get('/livez', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_request, reply) => {
    const ready = await ping();
    return reply.code(ready ? 200 : 503).send({ status: ready ? 'ok' : 'unavailable' });
  });
  app.get('/me', async (request) => ({ name: request.maintainer?.name }));
  return app;
}
