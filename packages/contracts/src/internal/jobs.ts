// Every worker job kind, declared once: queue, payload, job id, attempts, backoff, concurrency, timeout and
// dead-letter queue (etl.md §3.2, §7). The worker registers them; a test fails if a kind lacks a field.
import { z } from 'zod';
import { caip2, count, publicId, walletRef } from '../common.ts';
import { providerId } from './observations.ts';
import { jobIdOf, poolDiscovered, poolKeyParts, strictPoolIdentity, tokenDiscovered } from './outbox.ts';

export type JobDefinition<P extends z.ZodType> = {
  queue: string;
  payload: P;
  jobId: (payload: z.infer<P>) => string;
  /** A loop job (`refresh`, ...) is one attempt: its next tick is the retry. */
  attempts: number;
  backoff: { type: 'fixed' | 'exponential'; delayMs: number };
  concurrency: number;
  timeoutMs: number;
  deadLetter: string;
};

/** Declares a job kind; the type makes every field required and keeps the payload type for `jobId`. */
export const defineJob = <P extends z.ZodType>(job: JobDefinition<P>): JobDefinition<P> => job;

const tick = count.meta({ description: 'The tick number the loop job runs for.' });
const noBackoff = { type: 'fixed', delayMs: 0 } as const;
const exponential = { type: 'exponential', delayMs: 1_000 } as const;
const dead = (queue: string) => `${queue}.dead`;

export const refresh = /* @__PURE__ */ defineJob({
  queue: 'refresh',
  payload: z.strictObject({ chain: caip2, tick }),
  jobId: ({ chain, tick }) => `${chain}:${tick}`,
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 10_000,
  deadLetter: dead('refresh'),
});
export const providerRefresh = /* @__PURE__ */ defineJob({
  queue: 'provider-refresh',
  payload: z.strictObject({ provider: providerId, tick }),
  jobId: ({ provider, tick }) => `${provider}:${tick}`,
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 30_000,
  deadLetter: dead('provider-refresh'),
});
export const tokenMetadata = /* @__PURE__ */ defineJob({
  queue: 'token-metadata',
  payload: z.strictObject({ chain: caip2, tick }),
  jobId: ({ chain, tick }) => `${chain}:${tick}`,
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 30_000,
  deadLetter: dead('token-metadata'),
});
export const poolFee = /* @__PURE__ */ defineJob({
  queue: 'pool-fee',
  payload: z.strictObject({ chain: caip2, tick }),
  jobId: ({ chain, tick }) => `${chain}:${tick}`,
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 30_000,
  deadLetter: dead('pool-fee'),
});
export const enrich = /* @__PURE__ */ defineJob({
  queue: 'enrich',
  payload: z.strictObject({ event: z.discriminatedUnion('type', [poolDiscovered, tokenDiscovered]) }),
  jobId: ({ event }) => jobIdOf(event),
  attempts: 5,
  backoff: exponential,
  concurrency: 8,
  timeoutMs: 60_000,
  deadLetter: dead('enrich'),
});
export const poolHistory = /* @__PURE__ */ defineJob({
  queue: 'pool-history',
  payload: z.strictObject({ pool: strictPoolIdentity }),
  jobId: ({ pool }) => poolKeyParts(pool).join(':'),
  attempts: 3,
  backoff: exponential,
  concurrency: 4,
  timeoutMs: 300_000,
  deadLetter: dead('pool-history'),
});
const DAY_SECONDS = 86_400;
/** The days a repair replaces, as Unix seconds of two UTC midnights: every bucket of every resolution is whole inside it. */
export const candleRepair = /* @__PURE__ */ defineJob({
  queue: 'candle-repair',
  payload: z
    .strictObject({
      pool: strictPoolIdentity,
      from: count.meta({ description: 'The first second of the first day replaced, a UTC midnight.' }),
      to: count.meta({ description: 'The end of the last day replaced, exclusive, a UTC midnight.' }),
    })
    .refine((range) => range.from % DAY_SECONDS === 0 && range.to % DAY_SECONDS === 0 && range.from < range.to, {
      message: 'a repair covers whole days',
    }),
  jobId: ({ pool, from, to }) => [...poolKeyParts(pool), from, to].join(':'),
  attempts: 3,
  backoff: exponential,
  concurrency: 2,
  timeoutMs: 300_000,
  deadLetter: dead('candle-repair'),
});
export const walletBackfill = /* @__PURE__ */ defineJob({
  queue: 'wallet-backfill',
  payload: z.strictObject({ wallet: walletRef }),
  jobId: ({ wallet }) => wallet,
  attempts: 5,
  backoff: exponential,
  concurrency: 2,
  timeoutMs: 600_000,
  deadLetter: dead('wallet-backfill'),
});
export const operationStatus = /* @__PURE__ */ defineJob({
  queue: 'operation-status',
  payload: z.strictObject({ operation: publicId }),
  jobId: ({ operation }) => operation,
  attempts: Number.MAX_SAFE_INTEGER, // until the operation is final
  backoff: { type: 'fixed', delayMs: 2_000 },
  concurrency: 16,
  timeoutMs: 30_000,
  deadLetter: dead('operation-status'),
});
export const antiEntropy = /* @__PURE__ */ defineJob({
  queue: 'anti-entropy',
  payload: z.strictObject({ level: z.enum(['hot', 'warm', 'cooling']), tick }),
  jobId: ({ level, tick }) => `${level}:${tick}`,
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 60_000,
  deadLetter: dead('anti-entropy'),
});
export const fx = /* @__PURE__ */ defineJob({
  queue: 'fx',
  payload: z.strictObject({ hour: count }),
  jobId: ({ hour }) => String(hour),
  attempts: 5,
  backoff: exponential,
  concurrency: 1,
  timeoutMs: 30_000,
  deadLetter: dead('fx'),
});
export const sanctions = /* @__PURE__ */ defineJob({
  queue: 'sanctions',
  payload: z.strictObject({ day: count }),
  jobId: ({ day }) => String(day),
  attempts: 5,
  backoff: exponential,
  concurrency: 1,
  timeoutMs: 120_000,
  deadLetter: dead('sanctions'),
});
export const attentionTrim = /* @__PURE__ */ defineJob({
  queue: 'attention-trim',
  payload: z.strictObject({ chain: caip2, tick }),
  jobId: ({ chain, tick }) => `${chain}:${tick}`,
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 30_000,
  deadLetter: dead('attention-trim'),
});
export const discover = /* @__PURE__ */ defineJob({
  queue: 'discover',
  payload: z.strictObject({ chain: caip2, tick }),
  jobId: ({ chain, tick }) => `${chain}:${tick}`,
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 30_000,
  deadLetter: dead('discover'),
});
export const idempotencyPurge = /* @__PURE__ */ defineJob({
  queue: 'idempotency-purge',
  payload: z.strictObject({ day: count }),
  jobId: ({ day }) => String(day),
  attempts: 5,
  backoff: exponential,
  concurrency: 1,
  timeoutMs: 120_000,
  deadLetter: dead('idempotency-purge'),
});
export const positionValuation = /* @__PURE__ */ defineJob({
  queue: 'position-valuation',
  payload: z.strictObject({ tick }),
  jobId: ({ tick }) => String(tick),
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 120_000,
  deadLetter: dead('position-valuation'),
});
export const warmUp = /* @__PURE__ */ defineJob({
  queue: 'warm-up',
  payload: z.strictObject({ tick }),
  jobId: ({ tick }) => String(tick),
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 120_000,
  deadLetter: dead('warm-up'),
});
export const alertRange = /* @__PURE__ */ defineJob({
  queue: 'alert-range',
  payload: z.strictObject({ tick }),
  jobId: ({ tick }) => String(tick),
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 120_000,
  deadLetter: dead('alert-range'),
});
export const alertAccount = /* @__PURE__ */ defineJob({
  queue: 'alert-account',
  payload: z.strictObject({ tick }),
  jobId: ({ tick }) => String(tick),
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 60_000,
  deadLetter: dead('alert-account'),
});
export const alertDigest = /* @__PURE__ */ defineJob({
  queue: 'alert-digest',
  payload: z.strictObject({ tick }),
  jobId: ({ tick }) => String(tick),
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 120_000,
  deadLetter: dead('alert-digest'),
});
export const outboxDispatch = /* @__PURE__ */ defineJob({
  queue: 'outbox-dispatch',
  payload: z.strictObject({}),
  jobId: () => 'outbox-dispatch',
  attempts: 1,
  backoff: noBackoff,
  concurrency: 1,
  timeoutMs: 30_000,
  deadLetter: dead('outbox-dispatch'),
});

/** Every job kind, by name. */
export const JOBS = {
  refresh,
  'provider-refresh': providerRefresh,
  'token-metadata': tokenMetadata,
  'pool-fee': poolFee,
  enrich,
  'pool-history': poolHistory,
  'candle-repair': candleRepair,
  'wallet-backfill': walletBackfill,
  'operation-status': operationStatus,
  'anti-entropy': antiEntropy,
  'attention-trim': attentionTrim,
  discover,
  'warm-up': warmUp,
  'position-valuation': positionValuation,
  'alert-range': alertRange,
  'alert-account': alertAccount,
  'alert-digest': alertDigest,
  fx,
  sanctions,
  'idempotency-purge': idempotencyPurge,
  'outbox-dispatch': outboxDispatch,
} as const;
