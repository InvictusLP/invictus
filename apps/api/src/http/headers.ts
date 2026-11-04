import type { FastifyInstance } from 'fastify';

const HARDENING = {
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-site',
  'referrer-policy': 'no-referrer',
} as const;

/**
 * Security headers on every answer. The public listener also pins HTTPS; the internal one is plain HTTP on the private
 * network, where that header would mean nothing.
 */
export function registerHeaders(app: FastifyInstance, kind: 'public' | 'internal'): void {
  app.addHook('onRequest', (_request, reply, done) => {
    reply.headers(HARDENING);
    if (kind === 'public') reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    done();
  });
}
