import type { ContractOperation, OperationById, OperationId } from '@invictus/contracts';
import type { Clock } from '@invictus/observability';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { Db } from '../auth/db.ts';
import { privateDb } from '../auth/db.ts';
import type { IdentityDirectory } from '../auth/identity-directory.ts';
import type { SignIn } from '../auth/sign-in.ts';
import type { TelegramKeys } from '../auth/telegram-keys.ts';
import type { WalletDirectory } from '../auth/wallet-directory.ts';
import type { ResponseCache } from '../cache/store.ts';
import type { Attention } from '../live/attention.ts';
import type { Services } from '../services.ts';
import type { ApiSettings } from '../settings.ts';
import { type CachePolicy, serveCached } from './cache.ts';
import { type CallerIdentity, COOKIE, SESSION_COOKIE, sessionHashOf } from './gate.ts';
import { type Idempotency, readIdempotency } from './idempotency.ts';
import { claimKey, finishKey, releaseKey } from './idempotent.ts';
import { parseInput } from './input.ts';
import { parseOutput } from './output.ts';
import { AppError, sendProblem } from './problem.ts';

/** What every request shares. */
export type Shared = {
  readonly webOrigin: string;
  readonly services: Services;
  readonly log: FastifyBaseLogger;
  readonly settings: () => ApiSettings;
  readonly clock: Clock;
  readonly attention: Attention;
  /** The deployment's name, which prefixes every key the API keeps in Redis. */
  readonly env: string;
  /** What sign-in needs; absent while the environment has no keys, which refuses every sign-in. */
  readonly signIn?: SignIn;
  /** What a wallet is registered against; absent while the vendor's server side is not configured, which refuses it. */
  readonly walletDirectory?: WalletDirectory;
  /** What linked logins are re-read from; absent while the vendor's app secret is not set, which refuses the sync. */
  readonly identityDirectory?: IdentityDirectory;
  /** The keys a Telegram link is stored under; absent while the environment has none, which refuses linking. */
  readonly telegramKeys?: TelegramKeys;
};

/** What a handler reaches: the shared parts and who is calling. */
export type Ctx = Shared & { readonly caller: CallerIdentity };

/** What a handler learns about the request itself: who calls, and the one way to private data. */
export type Call = {
  readonly caller: CallerIdentity;
  /** The hash the caller's session is stored under, from its cookie. */
  readonly session: string | undefined;
  readonly ip: string;
  readonly userAgent: string | undefined;
  readonly db: Db;
  /** The signed-in principal; a caller without one is refused 401. */
  readonly principal: () => string;
  readonly cookie: { readonly set: (value: string, maxAgeSeconds: number) => void; readonly clear: () => void };
};

type Request<Id extends OperationId> = OperationById<Id>['request'];
type Answer<Id extends OperationId> = OperationById<Id>['response'];

/** The parsed path, query and body of an operation, as its registry entry declares them. */
type Input<Id extends OperationId> = {
  [K in keyof Request<Id>]: Request<Id>[K] extends z.ZodType ? z.output<Request<Id>[K]> : never;
};
export type Output<Id extends OperationId> =
  Answer<Id> extends { schema: infer S extends z.ZodType } ? z.output<S> : undefined;

export type Bound<Id extends OperationId> = {
  readonly id: Id;
  readonly run: (ctx: Ctx, input: Input<Id>, call: Call) => Promise<Output<Id>>;
  /** Only a public GET has one; its answer is then built once per version and served as bytes. */
  readonly cache?: CachePolicy<Ctx, Input<Id>>;
};

/** Binds a handler to an operation id; the registry entry types its input and its answer. */
export const handler = <const Id extends OperationId>(
  id: Id,
  run: Bound<Id>['run'],
  cache?: Bound<Id>['cache'],
): Bound<Id> => ({ id, run, ...(cache && { cache }) });

/** A bound handler with its operation erased, as the route table holds it. */
export type Erased = {
  readonly run: (ctx: Ctx, input: never, call: Call) => Promise<unknown>;
  readonly cache?: CachePolicy<Ctx, never>;
};

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The registry entry a route serves. */
    operationId?: string;
  }
  interface FastifyRequest {
    /** Set by the input step before a handler runs. */
    input: unknown;
    /** Set on an idempotent write: its key and the hash of its body. */
    idempotency?: Idempotency;
    /** How a cacheable answer was served; absent when it was not cacheable. */
    cacheResult?: 'hit' | 'miss' | '304';
  }
}

/** `/v1/pools/{chain}` is `/v1/pools/:chain` in Fastify. */
const fastifyUrl = (path: string): string => path.replace(/\{(\w+)\}/g, ':$1');

const callOf = (request: FastifyRequest, reply: FastifyReply, ctx: Ctx): Call => ({
  caller: request.caller,
  session: sessionHashOf(request),
  ip: request.ip,
  userAgent: request.headers['user-agent'],
  db: privateDb(ctx.services.pool),
  principal: () => {
    if (request.caller.kind !== 'session') throw new AppError(401, 'unauthenticated', 'Authentication required');
    return request.caller.principal;
  },
  cookie: {
    set: (value, maxAgeSeconds) => void reply.setCookie(SESSION_COOKIE, value, { ...COOKIE, maxAge: maxAgeSeconds }),
    clear: () => void reply.clearCookie(SESSION_COOKIE, COOKIE),
  },
});

/** Registers one registry entry as a route: its method, path and success status. `bound` absent answers 501. */
export function bind(
  app: FastifyInstance,
  operation: ContractOperation,
  bound: Erased | undefined,
  shared: Shared,
  cache: ResponseCache,
): void {
  const { status } = operation.response;
  const policy = operation.method === 'get' && operation.auth === 'none' ? bound?.cache : undefined;
  app.route({
    method: operation.method.toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: fastifyUrl(operation.path),
    config: { operationId: operation.operationId },
    preHandler: async (request) => {
      // A write is held to its input rules before the answer to a missing handler, so a request that breaks them is
      // refused the same way whether or not its handler exists yet.
      if (!bound && operation.method === 'get') return;
      request.input = parseInput(operation, request);
      if (operation.idempotent) request.idempotency = readIdempotency(request);
    },
    handler: async (request: FastifyRequest, reply) => {
      if (!bound) {
        return sendProblem(reply, {
          status: 501,
          title: 'Not implemented',
          code: 'not_implemented',
          detail: `${operation.operationId} is not served yet.`,
        });
      }
      const input = request.input as never;
      const ctx: Ctx = { ...shared, caller: request.caller };
      const call = callOf(request, reply, ctx);
      if (policy) {
        return serveCached(cache, request, reply, {
          operationId: operation.operationId,
          input,
          version: await policy.version(ctx, input),
          maxAgeSeconds: policy.maxAgeSeconds,
          staleWhileRevalidateSeconds: policy.staleWhileRevalidateSeconds,
          build: async () => Buffer.from(JSON.stringify(parseOutput(operation, await bound.run(ctx, input, call)))),
        });
      }
      // A write of a signed-in account runs once per key: the key is claimed before the handler, answered with the first
      // answer on a repeat, refused for another body, and let go when the write fails. Callers without a principal
      // (sign-in) have no row to hold a key under, and keep only the header's shape check.
      const key = request.idempotency;
      const principal = request.caller?.kind === 'session' ? request.caller.principal : undefined;
      const route = `${operation.method} ${operation.path}`;
      if (key && principal) {
        const { inFlightSeconds } = ctx.settings()['api.idempotency'];
        const claim = await claimKey(call.db, principal, key, route, inFlightSeconds);
        if (claim.kind === 'replay') {
          const replayed = reply
            .code(claim.status)
            .header('cache-control', 'private, no-store')
            .header('idempotent-replayed', 'true');
          return claim.status === 204 ? replayed.send() : replayed.send(claim.body);
        }
      }
      let output: ReturnType<typeof parseOutput>;
      try {
        output = parseOutput(operation, await bound.run(ctx, input, call));
      } catch (error) {
        if (key && principal)
          await releaseKey(call.db, principal, key).catch((failed: unknown) =>
            ctx.log.warn({ err: failed }, 'an idempotency key could not be released'),
          );
        throw error;
      }
      if (key && principal)
        await finishKey(
          call.db,
          principal,
          key,
          status,
          status === 204 ? undefined : output,
          ctx.settings()['api.idempotency'].retainSeconds,
        ).catch(async (failed: unknown) => {
          // An answer that cannot be kept (too large, a fault) must not leave the key claimed for the retry to wait on.
          ctx.log.warn({ err: failed }, 'an idempotency answer could not be kept');
          await releaseKey(call.db, principal, key).catch(() => undefined);
        });
      // An account's answer is never kept by a shared cache either; only an answer open to anyone is cacheable at all.
      const control = operation.auth === 'none' ? 'no-store' : 'private, no-store';
      if (status === 204) return reply.code(204).header('cache-control', control).send();
      return reply.code(status).header('cache-control', control).send(output);
    },
  });
}
