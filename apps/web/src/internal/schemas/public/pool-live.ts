// Schema construction is pure: unused contracts can be removed from browser bundles.
// DRAFT. The messages of the live stream as the web prototype speaks them (WP-44, decisions D60 to D62). The wire format
// of `WS /v1/live` is not designed yet: WP-11 fixes it, and this file is replaced then. What it already follows from the
// documents: one connection per tab carries every subscription; a subscription starts with a snapshot; every change
// after it is a delta with the next revision; a client that sees a gap asks for a resync and gets a new snapshot; a
// subscription says which screen asks and whether the tab is visible (D62).
import { z } from 'zod';
import { CANDLE_INTERVALS, candleSchema, SWAP_LIMIT, swapSchema } from './pool-detail.ts';
import { decimal, measured, unixSeconds } from './pools.ts';

/** The most subscriptions one connection holds (D44). */
export const LIVE_SUBSCRIPTION_LIMIT = 50;
/** The screens a subscription can come from. */
export const LIVE_SCREENS = ['workstation'] as const;

/** A topic names one live item: `pool/` and the five parts of the pool's link. */
const topic = /* @__PURE__ */ z
  .string()
  .regex(/^pool\/[^/]+(\/[^/]+){4}$/)
  .max(400);

export const liveClientMessageSchema = /* @__PURE__ */ z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    topic,
    /** The interval of the forming candle the subscriber draws. */
    interval: z.enum(CANDLE_INTERVALS),
    screen: z.enum(LIVE_SCREENS),
    visible: z.boolean(),
  }),
  z.object({ type: z.literal('unsubscribe'), topic }),
  z.object({ type: z.literal('resync'), topic }),
]);

/** What a pool's live state is: the price, the forming candle and the last swaps. */
export const poolLiveStateSchema = /* @__PURE__ */ z.object({
  /** One base token in the quote token. */
  price: measured(decimal),
  /** The base token in US dollars, from its reference route. */
  priceUsd: measured(decimal),
  interval: z.enum(CANDLE_INTERVALS),
  /** The forming candle of `interval`. */
  candle: candleSchema,
  /** Newest first. */
  swaps: z.array(swapSchema).max(SWAP_LIMIT),
  /** Bumped when the pool's liquidity map changed, so a depth that was read before it is read again. */
  liquidityRevision: z.number().int().nonnegative(),
});

const revision = /* @__PURE__ */ z.number().int().nonnegative();

export const liveServerMessageSchema = /* @__PURE__ */ z.discriminatedUnion('type', [
  /** The first message of a connection: the name the client sends its own messages under. */
  z.object({ type: z.literal('hello'), connection: z.string().regex(/^[\w-]{8,64}$/) }),
  z.object({ type: z.literal('snapshot'), topic, revision, state: poolLiveStateSchema, asOf: unixSeconds }),
  z.object({
    type: z.literal('delta'),
    topic,
    revision,
    asOf: unixSeconds,
    price: decimal.optional(),
    priceUsd: decimal.optional(),
    candle: candleSchema.optional(),
    /** New swaps, newest first. */
    swaps: z.array(swapSchema).max(SWAP_LIMIT).optional(),
    liquidityRevision: z.number().int().nonnegative().optional(),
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
export type LiveDelta = Extract<LiveServerMessage, { type: 'delta' }>;
export type LiveSnapshot = Extract<LiveServerMessage, { type: 'snapshot' }>;
