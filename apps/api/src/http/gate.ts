import { createHash, timingSafeEqual } from 'node:crypto';
import type { ContractOperation } from '@invictus/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { ApiSettings } from '../settings.ts';
import { GATE } from './gate-script.ts';
import { AppError } from './problem.ts';

/** Who is calling, as the gate resolved it. */
export type CallerIdentity =
  | { readonly kind: 'anon'; readonly ip: string }
  | { readonly kind: 'session'; readonly principal: string; readonly touch: boolean }
  | { readonly kind: 'service' };

declare module 'fastify' {
  interface FastifyRequest {
    caller: CallerIdentity;
  }
}

export const SESSION_COOKIE = '__Host-invictus_session';

type GateReply = [state: string, retryAfterMs: number, principal: string, touch: number];
type GateCommand = (session: string, touch: string, ...args: string[]) => Promise<GateReply>;

/** The limits of one bucket as GCRA takes them: the time one unit costs and how much can be spent ahead. */
export const bucket = ({ perMinute, burst }: { perMinute: number; burst: number }) => {
  const interval = Math.ceil(60_000 / perMinute);
  return { interval, tolerance: (burst - 1) * interval };
};

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const cookieOf = (header: string | undefined, name: string): string | undefined =>
  header
    ?.split(';')
    .map((part) => part.trim().split('='))
    .find(([key]) => key === name)?.[1];

/** What one request spends: the operation's own cost, else the read or write default. */
export const costOf = (operation: ContractOperation, gate: ApiSettings['api.gate']): number =>
  gate.costs[operation.operationId] ?? (operation.method === 'get' ? gate.readCost : gate.writeCost);

/** The hash a session is stored under, from a request's cookie; undefined without one. */
export const sessionHashOf = (cookieHeader: string | undefined): string | undefined => {
  const cookie = cookieOf(cookieHeader, SESSION_COOKIE);
  return cookie ? sha256(cookie) : undefined;
};

export type Gate = (request: FastifyRequest, cost: number) => Promise<CallerIdentity>;

export function createGate(redis: Redis, env: string, settings: () => ApiSettings['api.gate']): Gate {
  redis.defineCommand('apiGate', { numberOfKeys: 2, lua: GATE });
  const run = (redis as unknown as { apiGate: GateCommand }).apiGate.bind(redis);
  return async (request, cost) => {
    const gate = settings();
    const cookie = cookieOf(request.headers.cookie, SESSION_COOKIE);
    const session = cookie ? sha256(cookie) : 'none';
    const pub = bucket(gate.public);
    const priv = bucket(gate.private);
    const [state, retryAfterMs, principal, touch] = await run(
      `${env}:session:${session}`,
      `${env}:touch:${session}`,
      cookie ? '1' : '0',
      `${env}:rl:`,
      request.ip,
      String(cost),
      String(pub.interval),
      String(pub.tolerance),
      String(priv.interval),
      String(priv.tolerance),
      String(gate.sessionIdleMs),
      String(gate.sessionAbsoluteMs),
      '',
    );
    if (state === 'deny') throw new AppError(401, 'session_ended', 'Session ended');
    if (state === 'limit') {
      throw new AppError(429, 'rate_limited', 'Too many requests', {
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      });
    }
    // An unknown cookie is anonymous here; the database answers it once sessions exist.
    return state === 'ok' ? { kind: 'session', principal, touch: touch === 1 } : { kind: 'anon', ip: request.ip };
  };
}

const matches = (given: string, expected: string): boolean => {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
};

export type GateOptions = {
  readonly kind: 'public' | 'internal';
  readonly redis: Redis;
  readonly env: string;
  readonly settings: () => ApiSettings['api.gate'];
  /** The Telegram app's bearer credential, accepted on the internal listener only. */
  readonly serviceToken: string;
  readonly operations: ReadonlyMap<string, ContractOperation>;
};

/**
 * Sets `request.caller` on every operation route. Public: the session cookie and the rate limit in one Redis call; an
 * `Authorization` header there is refused, so the service credential cannot be used from outside. Internal: the
 * bearer is the only way in.
 */
export function registerGate(app: FastifyInstance, options: GateOptions): void {
  const { kind, redis, env, settings, serviceToken, operations } = options;
  const gate = createGate(redis, env, settings);
  app.addHook('preHandler', async (request) => {
    const operation = operations.get(request.routeOptions.config.operationId ?? '');
    if (!operation) return;
    const authorization = request.headers.authorization;
    if (kind === 'internal') {
      const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
      if (bearer === undefined || !matches(bearer, serviceToken)) {
        throw new AppError(401, 'unauthenticated', 'Authentication required');
      }
      request.caller = { kind: 'service' };
      return;
    }
    if (authorization !== undefined) throw new AppError(401, 'unauthenticated', 'Authentication required');
    request.caller = await gate(request, costOf(operation, settings()));
  });
}
