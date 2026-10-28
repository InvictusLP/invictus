// Every failed request answers with RFC 9457 problem details (`application/problem+json`), keeping the web's `code`
// and `retryAfterSeconds` as extension members (ADR-0083, GAP-002).
import { z } from 'zod';
import { caip2, publicId, walletRef } from './common.ts';

export const problemSchema = /* @__PURE__ */ z.object({
  type: z.string().max(200),
  title: z.string().max(200),
  status: z.number().int().min(400).max(599),
  detail: z.string().max(500).optional(),
  /** What a client branches on: `taken`, `wallet_busy`, `review_superseded`, … */
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  /** Seconds to wait before asking again, on 429 and 503. */
  retryAfterSeconds: z.number().int().positive().optional(),
  /** The fields that were refused, on 400. */
  errors: z
    .array(z.object({ field: z.string().max(200), code: z.string().max(64), message: z.string().max(200).optional() }))
    .max(50)
    .optional(),
});
export type Problem = z.infer<typeof problemSchema>;

/** 409 `wallet_busy`: an operation in flight holds the wallet on this chain until it ends (H2). */
export const walletBusyProblemSchema = /* @__PURE__ */ problemSchema.extend({
  status: z.literal(409),
  code: z.literal('wallet_busy'),
  operationId: publicId,
  wallet: walletRef,
  chain: caip2,
});
