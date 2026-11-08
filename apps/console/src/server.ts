import { createHash } from 'node:crypto';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import type { ConsoleMaintainer } from '@invictus/db';
import { logSecurityEvent } from '@invictus/observability';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyReply } from 'fastify';
import { type AccessSettings, allowed } from './settings.ts';
import type { StepUpGate } from './step-up.ts';

export type ServerDeps = {
  readonly origin: string;
  readonly settings: () => AccessSettings;
  readonly now: () => Date;
  /** The maintainer a session belongs to, marked active; null when it is not open. */
  readonly session: (
    key: { tokenHash: Buffer; deviceHash: Buffer },
    limits: { now: Date; idleMs: number; absoluteMs: number },
  ) => Promise<ConsoleMaintainer | null>;
  readonly endSession: (sessionId: string, now: Date) => Promise<boolean>;
  readonly ping: () => Promise<boolean>;
  readonly log: FastifyBaseLogger;
  /** Registers the sign-in routes, which need no session. */
  readonly signIn: (app: FastifyInstance) => void;
  /** Registers the step-up routes, and gives the gate every change route runs first. */
  readonly stepUp: (app: FastifyInstance) => StepUpGate;
  /** The modules' routes, each change behind `gate.require(action)`. */
  readonly modules?: (app: FastifyInstance, gate: StepUpGate) => void;
  /** The edge proxy's exact addresses, whose forwarded client address is trusted; none by default. */
  readonly trustProxy?: readonly string[];
};

declare module 'fastify' {
  interface FastifyRequest {
    maintainer: ConsoleMaintainer | null;
  }
}

export const SESSION_COOKIE = '__Host-console_session';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROBES = new Set(['/livez', '/readyz']);
const WINDOW_MS = 60_000;

export const sha256 = (text: string) => createHash('sha256').update(text).digest();

const problem = (reply: FastifyReply, status: 401 | 403 | 429 | 503, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * The console's listener, on its own origin. A request is served only from an allowed address, within its rate, with
 * an open maintainer session on this device; a change also needs this origin. No user session exists here: the cookie
 * is the console's own, hashed in its own table. Any failure refuses.
 */
export async function buildServer(deps: ServerDeps) {
  const { origin, settings, now, log } = deps;
  const app = Fastify({
    loggerInstance: log,
    trustProxy: deps.trustProxy ? [...deps.trustProxy] : false,
    bodyLimit: 64 * 1024,
  });
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  });
  await app.register(cookie);
  app.decorateRequest('maintainer', null);
  app.addHook('onSend', async (_request, reply) => {
    reply.header('x-robots-tag', 'noindex, nofollow');
    reply.header('cache-control', 'no-store');
  });

  // One window per address, in memory: the console runs as one instance.
  const windows = new Map<string, { start: number; count: number }>();
  const limited = (ip: string, perMinute: number) => {
    const at = now().getTime();
    const window = windows.get(ip);
    if (!window || at - window.start >= WINDOW_MS) {
      if (windows.size > 10_000) windows.clear();
      windows.set(ip, { start: at, count: 1 });
      return false;
    }
    window.count += 1;
    return window.count > perMinute;
  };

  app.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    if (PROBES.has(path) && LOOPBACK.has(request.socket.remoteAddress ?? '')) return;
    const current = settings();
    if (!allowed(current.ipAllowlist, request.ip)) {
      logSecurityEvent(request.log, 'console_access', { outcome: 'refused', reason: 'address_not_allowed' });
      return problem(reply, 403, 'Forbidden');
    }
    if (limited(request.ip, current.perMinute)) return problem(reply, 429, 'Too many requests');
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers.origin !== origin) {
      logSecurityEvent(request.log, 'console_access', { outcome: 'refused', reason: 'bad_origin' });
      return problem(reply, 403, 'Forbidden');
    }
    // Sign-in is the one place a request has no session yet; the address, rate and origin checks above still apply.
    if (path.startsWith('/auth/')) return;
    const token = request.cookies[SESSION_COOKIE];
    if (!token) return problem(reply, 401, 'Sign in required');
    try {
      const maintainer = await deps.session(
        { tokenHash: sha256(token), deviceHash: sha256(request.headers['user-agent'] ?? '') },
        { now: now(), idleMs: current.sessionIdleMs, absoluteMs: current.sessionAbsoluteMs },
      );
      if (!maintainer) {
        logSecurityEvent(request.log, 'console_access', { outcome: 'refused', reason: 'no_session' });
        return problem(reply, 401, 'Sign in required');
      }
      request.maintainer = maintainer;
    } catch (error) {
      request.log.error({ err: error }, 'console session check failed');
      logSecurityEvent(request.log, 'console_access', { outcome: 'failed', reason: 'check_failed' });
      return problem(reply, 503, 'Unavailable');
    }
  });

  deps.signIn(app);
  const gate = deps.stepUp(app);
  deps.modules?.(app, gate);
  app.get('/livez', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_request, reply) => {
    const ready = await deps.ping();
    return reply.code(ready ? 200 : 503).send({ status: ready ? 'ok' : 'unavailable' });
  });
  app.get('/me', async (request) => {
    const { name, login, role } = request.maintainer as ConsoleMaintainer;
    return { name, login, role };
  });
  app.post('/sign-out', async (request, reply) => {
    await deps.endSession((request.maintainer as ConsoleMaintainer).sessionId, now());
    return reply.clearCookie(SESSION_COOKIE, { path: '/' }).code(204).send();
  });
  return app;
}
