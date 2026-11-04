import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { canonical } from './cache.ts';
import { AppError } from './problem.ts';

/** What a write's transaction needs to claim its key: the key and the hash of the body it was sent with. */
export type Idempotency = { readonly key: string; readonly requestHash: string };

const KEY = /^[\x21-\x7e]{1,200}$/;

/**
 * An idempotent write must carry an `Idempotency-Key` (1 to 200 printable characters, none of them a space). The body
 * is hashed in its canonical form, so the same write with its keys in another order is the same request.
 */
export function readIdempotency(request: FastifyRequest): Idempotency {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || !KEY.test(key)) {
    throw new AppError(400, 'idempotency_key_required', 'Idempotency-Key required', {
      detail: 'Send an Idempotency-Key header of 1 to 200 visible characters.',
    });
  }
  return {
    key,
    requestHash: createHash('sha256')
      .update(canonical(request.body ?? null))
      .digest('hex'),
  };
}
