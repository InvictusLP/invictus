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
  .max(400)
  .meta({ description: 'A live item: `pool/` and the five parts of the pool\'s path.', examples: ['pool/eip155:8453/uniswap/v3/base/0x4c36388be6f416a29c8d8eee81c771ce6be14b18'] });
const revision = /* @__PURE__ */ z
  .number()
  .int()
  .nonnegative()
  .meta({ description: 'The topic\'s revision; each delta is the next one, and a gap asks for a resync.' });
export const liveConnection = /* @__PURE__ */ z
  .string()
  .regex(/^[\w-]{8,64}$/)
  .meta({ description: 'The live connection, as the hello message of the stream named it.' });

export const liveClientMessageSchema = /* @__PURE__ */ z
  .discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe').meta({ description: 'Start the topic: a snapshot, then deltas.' }),
    topic,
    interval: z.enum(CANDLE_INTERVALS).meta({ description: 'The candle interval the deltas carry.' }),
    screen: z.enum(LIVE_SCREENS).meta({ description: 'The screen the topic is shown on.' }),
    visible: z.boolean().meta({ description: 'False while the tab is hidden; the server sends less.' }),
  }),
  z.object({ type: z.literal('unsubscribe').meta({ description: 'Stop the topic.' }), topic }),
  z.object({ type: z.literal('resync').meta({ description: 'Send the topic\'s snapshot again.' }), topic }),
])
  .meta({ description: 'A message to the live stream: subscribe to a topic, unsubscribe, or ask its resync.' });

export const poolLiveStateSchema = /* @__PURE__ */ z.object({
  price: measured(decimal),
  priceUsd: usd,
  interval: z.enum(CANDLE_INTERVALS),
  candle: candleSchema,
  /** Newest first. */
  swaps: z.array(swapSchema).max(SWAP_LIMIT).meta({ description: 'Newest first.' }),
  /** Bumped when the pool's liquidity map changed, so a depth read before it is read again. */
  liquidityRevision: revision.meta({ description: 'Bumped when the pool\'s liquidity map changed, so a depth read before it is read again.' }),
});

export const liveServerMessageSchema = /* @__PURE__ */ z
  .discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), connection: liveConnection }),
  z.object({ type: z.literal('snapshot'), topic, revision, state: poolLiveStateSchema, asOf: unixSeconds }),
  z.object({
    type: z.literal('delta'),
    topic,
    revision,
    asOf: unixSeconds,
    /** A field left out is unchanged; a value that became unavailable says so. */
    price: measured(decimal).optional().meta({ description: 'A field left out is unchanged; a value that became unavailable says so.' }),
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
])
  .meta({
    description:
      'A message of the live stream: hello names the connection; a topic starts with a snapshot and continues with ' +
      'deltas in revision order; error ends a topic or the connection.',
  });

export type LiveClientMessage = z.infer<typeof liveClientMessageSchema>;
export type LiveServerMessage = z.infer<typeof liveServerMessageSchema>;
export type PoolLiveState = z.infer<typeof poolLiveStateSchema>;
export type LiveDelta = Extract<LiveServerMessage, { type: 'delta' }>;
export type LiveSnapshot = Extract<LiveServerMessage, { type: 'snapshot' }>;
