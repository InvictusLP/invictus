// The live stream: `GET /v1/live` is Server-Sent Events (SSE first, no WebSocket and no oRPC); a client sends its
// subscriptions to `POST /v1/live/{connection}`. A subscription starts with a snapshot; every change after it is a
// delta with the next revision; a client that sees a gap asks for a resync.
import { z } from 'zod';
import { decimal, measured, unixSeconds, usd } from '../common.ts';
import { CANDLE_INTERVALS, candleSchema, SWAP_LIMIT, swapSchema } from './pool-detail.ts';

export const LIVE_SUBSCRIPTION_LIMIT = 50;
export const LIVE_SCREENS = ['workstation'] as const;

/** A topic names one live item: `pool/` and the five parts of the pool's path. */
const topic = /* @__PURE__ */ z
  .string()
  .regex(/^pool\/[^/]+(\/[^/]+){4}$/)
  .max(400);
const revision = /* @__PURE__ */ z.number().int().nonnegative();
export const liveConnection = /* @__PURE__ */ z.string().regex(/^[\w-]{8,64}$/);

export const liveClientMessageSchema = /* @__PURE__ */ z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    topic,
    interval: z.enum(CANDLE_INTERVALS),
    screen: z.enum(LIVE_SCREENS),
    visible: z.boolean(),
  }),
  z.object({ type: z.literal('unsubscribe'), topic }),
  z.object({ type: z.literal('resync'), topic }),
]);

export const poolLiveStateSchema = /* @__PURE__ */ z.object({
  price: measured(decimal),
  priceUsd: usd,
  interval: z.enum(CANDLE_INTERVALS),
  candle: candleSchema,
  /** Newest first. */
  swaps: z.array(swapSchema).max(SWAP_LIMIT),
  /** Bumped when the pool's liquidity map changed, so a depth read before it is read again. */
  liquidityRevision: revision,
});

export const liveServerMessageSchema = /* @__PURE__ */ z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), connection: liveConnection }),
  z.object({ type: z.literal('snapshot'), topic, revision, state: poolLiveStateSchema, asOf: unixSeconds }),
  z.object({
    type: z.literal('delta'),
    topic,
    revision,
    asOf: unixSeconds,
    /** A field left out is unchanged; a value that became unavailable says so. */
    price: measured(decimal).optional(),
    priceUsd: usd.optional(),
    candle: candleSchema.optional(),
    swaps: z.array(swapSchema).max(SWAP_LIMIT).optional(),
    liquidityRevision: revision.optional(),
  }),
  z.object({
    type: z.literal('error'),
    topic: topic.optional(),
    code: z.string().max(64),
    message: z.string().max(200),
  }),
]);

export type LiveClientMessage = z.infer<typeof liveClientMessageSchema>;
export type LiveServerMessage = z.infer<typeof liveServerMessageSchema>;
export type PoolLiveState = z.infer<typeof poolLiveStateSchema>;
