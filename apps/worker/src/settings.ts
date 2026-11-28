import { loadSettings, type SettingsRow } from '@invictus/config';
import type { DB } from '@invictus/db';
import { CATALOGUE } from '@invictus/providers';
import { type Kysely, sql } from 'kysely';
import { z } from 'zod';

const ms = z.int().min(1).max(3_600_000);
const seconds = z.int().min(1).max(31_536_000);

const providerLimit = z.strictObject({
  month_cap: z.int().min(0).max(1_000_000_000),
  reserve: z.int().min(0).max(1_000_000_000),
  stop_share: z.number().min(0).max(1),
});

/**
 * The worker's keys of `system.settings`, each with its schema and default. A row that is missing or invalid gives
 * the default. The lease keeps `renew < drain < ttl`: a holder stops working before its lease can lapse.
 */
export const settingSchemas = {
  'worker.lease': z
    .strictObject({ ttl_ms: ms, renew_ms: ms, drain_ms: ms })
    .refine((lease) => lease.renew_ms < lease.drain_ms && lease.drain_ms < lease.ttl_ms, {
      message: 'renew_ms < drain_ms < ttl_ms',
    }),
  'worker.outbox': z.strictObject({ batch: z.int().min(1).max(5_000), poll_ms: ms, rebuild_window_s: seconds }),
  'worker.refresh': z.strictObject({
    tick_ms: ms,
    batch: z.int().min(1).max(5_000),
    lookahead_ms: z.int().min(0).max(3_600_000),
    retry: z.strictObject({ base_ms: ms, cap_ms: ms }).refine((retry) => retry.base_ms <= retry.cap_ms),
    max_attempts: z.int().min(1).max(100),
    done_batch: z.int().min(1).max(1_000),
    multicall: z.strictObject({
      gasPerMember: z.int().min(1).max(30_000_000),
      maxReturnBytes: z.int().min(32).max(1_048_576),
      maxMembers: z.int().min(1).max(1_000),
    }),
  }),
  'worker.pool_fee': z.strictObject({
    tick_ms: ms,
    batch: z.int().min(1).max(500),
    max_age_s: seconds,
  }),
  'worker.token_metadata': z.strictObject({
    tick_ms: ms,
    batch: z.int().min(1).max(1_000),
    max_attempts: z.int().min(1).max(100),
  }),
  'worker.anti_entropy': z.strictObject({ warm_ms: ms, cooling_ms: ms, batch: z.int().min(1).max(1_000) }),
  /** Each chain's Discover first pages are rebuilt each `tick_ms`: the top `k` of the warm pools, read `batch` at a time. */
  'worker.discover': z.strictObject({ tick_ms: ms, k: z.int().min(1).max(500), batch: z.int().min(1).max(1_000) }),
  /** The warm keys are checked each `tick_ms`; a lost cache is refilled in pages of `batch` pools, `concurrency` at once. */
  'worker.warm_up': z.strictObject({
    tick_ms: ms,
    batch: z.int().min(1).max(5_000),
    concurrency: z.int().min(1).max(64),
    /** The most pools one refill writes; the rest come with their next event. */
    max_pools: z.int().min(1).max(1_000_000),
  }),
  /** The fiat rates read each `tick_ms`: the currencies users may show figures in, as ISO 4217 codes. */
  'worker.fx': z.strictObject({
    tick_ms: ms,
    currencies: z
      .array(z.string().regex(/^[A-Z]{3}$/))
      .min(1)
      .max(32),
  }),
  /**
   * A repair rebuilds candles from the swaps the database keeps, no further back than `swap_days` days (at least two, as the current day is never repaired), and writes the
   * lower resolutions only for the last `lower_days`, which the database keeps them for.
   */
  'worker.candle_repair': z.strictObject({
    swap_days: z.int().min(2).max(30),
    /** At most the days the database keeps the lower resolutions (`candles_ltf`'s retention). */
    lower_days: z.int().min(1).max(7),
    /** A repair waits while the indexer's cursor is further than this many blocks behind the chain's head. */
    indexer_lag_blocks: z.int().min(0).max(1_000_000),
    /** A repair waits until the chain's head is this many seconds past the end of its range, so the audit has settled it. */
    settle_s: z.int().min(0).max(86_400),
    recheck_s: z.int().min(1).max(3_600),
    max_wait_s: z.int().min(0).max(604_800),
  }),
  /** The history of a pool before the indexer's coverage: days of its logs replayed, and the logs read in pieces. */
  'worker.pool_history': z.strictObject({
    replay_days: z.int().min(1).max(7),
    provider_days: z.int().min(1).max(365),
    /** Days one provider call covers at most (an answer holds at most 2000 bars: 83 days of hourly ones). */
    provider_chunk_days: z.int().min(1).max(83).default(80),
    blocks_per_read: z.int().min(1).max(100_000),
    header_concurrency: z.int().min(1).max(32),
  }),
  /** A wallet's history from its position manager: logs read in pieces of `blocks_per_read` blocks, `tokens_per_query` position tokens to a filter (the node's OR list holds 32). */
  'worker.wallet_backfill': z.strictObject({
    blocks_per_read: z.int().min(1).max(100_000),
    tokens_per_query: z.int().min(1).max(32),
    /** Headers of an answer's blocks read at once, to check its logs against them. */
    header_concurrency: z.int().min(1).max(32),
  }),
  /** Expired attention is dropped and new pools found each `tick_ms`, `batch` pools to a page. */
  'worker.attention_trim': z.strictObject({ tick_ms: ms, batch: z.int().min(1).max(1_000) }),
  /** The sanctions list is read each `tick_s` seconds. */
  'worker.sanctions': z.strictObject({ tick_s: seconds }),
  /** Expired idempotency keys are deleted each `tick_s` seconds, `batch` rows to a statement. */
  'worker.idempotency_purge': z.strictObject({ tick_s: seconds, batch: z.int().min(1).max(100_000) }),
  /** Open holdings are valued every `tick_s` seconds, `batch` to a page. */
  'worker.position_valuation': z.strictObject({ tick_s: seconds, batch: z.int().min(1).max(5_000) }),
  /** Sign-ins of the last `lookback_s` seconds are checked every `tick_s` seconds, `batch` to a page. */
  /** Yesterday's daily digests are made every `tick_s` seconds, `batch` accounts to a page, `max_lines` kinds to a message. */
  'worker.alert_digest': z.strictObject({
    tick_s: seconds,
    batch: z.int().min(1).max(5_000),
    max_lines: z.int().min(1).max(100),
  }),
  'worker.alert_account': z.strictObject({ tick_s: seconds, batch: z.int().min(1).max(5_000), lookback_s: seconds }),
  /** Range and stale-source alerts are evaluated every `tick_s` seconds, `batch` rules to a page; a chain head not refreshed for `stale_s` seconds is stale. */
  'worker.alert_range': z.strictObject({ tick_s: seconds, batch: z.int().min(1).max(5_000), stale_s: seconds }),
  'worker.provider_refresh': z.strictObject({
    tick_ms: ms,
    /** Tokens one pass reads at most, and how many at once. */
    batch: z.int().min(1).max(500),
    concurrency: z.int().min(1).max(16),
    /** The age past which a token's security is read again. */
    max_age_s: seconds,
    /** A token whose read failed is asked again after a doubling delay, `max_attempts` times in all. */
    retry: z.strictObject({ base_ms: ms, cap_ms: ms }).refine((retry) => retry.base_ms <= retry.cap_ms),
    max_attempts: z.int().min(1).max(20),
  }),
  /** Per metered provider, in the provider's own unit (calls here); past `stop_share` only security calls go on. */
  'worker.provider_budget': z.strictObject({
    goplus: providerLimit,
    honeypot: providerLimit,
    geckoterminal: providerLimit,
    codex: providerLimit.default({ month_cap: 0, reserve: 0, stop_share: 0.9 }),
  }),
  'worker.queue_retention': z.strictObject({
    completed_s: seconds,
    completed_max: z.int().min(0).max(1_000_000),
    failed_s: seconds,
  }),
} as const;

export type QueueRetention = z.infer<(typeof settingSchemas)['worker.queue_retention']>;

export const settingDefaults = {
  'worker.lease': { ttl_ms: 15_000, renew_ms: 5_000, drain_ms: 10_000 },
  'worker.outbox': { batch: 500, poll_ms: 500, rebuild_window_s: 86_400 },
  'worker.refresh': {
    tick_ms: 1_000,
    batch: 500,
    lookahead_ms: 1_000,
    retry: { base_ms: 1_000, cap_ms: 60_000 },
    max_attempts: 5,
    done_batch: 100,
    multicall: { gasPerMember: 500_000, maxReturnBytes: 4_096, maxMembers: 200 },
  },
  'worker.pool_fee': { tick_ms: 10_000, batch: 100, max_age_s: 3_600 },
  'worker.token_metadata': { tick_ms: 5_000, batch: 60, max_attempts: 3 },
  'worker.anti_entropy': { warm_ms: 300_000, cooling_ms: 3_600_000, batch: 500 },
  'worker.fx': { tick_ms: 3_600_000, currencies: ['EUR', 'IDR'] },
  'worker.candle_repair': {
    swap_days: 30,
    lower_days: 7,
    indexer_lag_blocks: 200,
    settle_s: 3600,
    recheck_s: 300,
    max_wait_s: 86_400,
  },
  'worker.pool_history': {
    replay_days: 7,
    provider_days: 30,
    provider_chunk_days: 80,
    blocks_per_read: 2_000,
    header_concurrency: 8,
  },
  'worker.wallet_backfill': { blocks_per_read: 2_000, tokens_per_query: 32, header_concurrency: 8 },
  'worker.attention_trim': { tick_ms: 60_000, batch: 500 },
  'worker.discover': { tick_ms: 15_000, k: 100, batch: 500 },
  'worker.sanctions': { tick_s: 86_400 },
  'worker.idempotency_purge': { tick_s: 86_400, batch: 10_000 },
  'worker.warm_up': { tick_ms: 10_000, batch: 500, concurrency: 8, max_pools: 50_000 },
  'worker.position_valuation': { tick_s: 60, batch: 500 },
  'worker.alert_range': { tick_s: 60, batch: 500, stale_s: 300 },
  'worker.alert_digest': { tick_s: 3600, batch: 500, max_lines: 20 },
  'worker.alert_account': { tick_s: 60, batch: 500, lookback_s: 600 },
  'worker.provider_refresh': {
    tick_ms: 60_000,
    batch: 20,
    concurrency: 4,
    max_age_s: CATALOGUE.honeypot.defaultMaxAgeS,
    retry: { base_ms: 60_000, cap_ms: 3_600_000 },
    max_attempts: 5,
  },
  'worker.provider_budget': {
    goplus: { month_cap: 900_000, reserve: 0, stop_share: 0.9 },
    honeypot: { month_cap: 900_000, reserve: 0, stop_share: 0.9 },
    geckoterminal: { month_cap: 900_000, reserve: 0, stop_share: 0.9 },
    // Off until the owner sets the cap from the Codex plan: the provider's bars are not read while it is 0.
    codex: { month_cap: 0, reserve: 0, stop_share: 0.9 },
  },
  'worker.queue_retention': { completed_s: 86_400, completed_max: 10_000, failed_s: 604_800 },
} as const satisfies { [K in keyof typeof settingSchemas]: z.infer<(typeof settingSchemas)[K]> };

/** `system.settings` is not in the generated types, so its rows are read as text. */
export const readSettingRows = (db: Kysely<DB>) => async (): Promise<readonly SettingsRow[]> =>
  (await sql<SettingsRow>`SELECT key, value FROM system.settings`.execute(db)).rows;

export const loadWorkerSettings = (options: {
  read: () => Promise<readonly SettingsRow[]>;
  onInvalid: (key: string) => void;
  onError: (error: unknown) => void;
  refreshMs: number;
}) => loadSettings({ schemas: settingSchemas, defaults: settingDefaults, ...options });
