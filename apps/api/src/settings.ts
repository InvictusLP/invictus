import { compareRatios, parseRatio } from '@invictus/core';
import { CONSENT_KINDS, decimal, settingsDocumentSchema, settingsSchema, TOKEN_CATEGORIES } from '@invictus/schemas';
import { z } from 'zod';

/** The `system.settings` value `api.runtime`; every field has a default below. */
const runtimeSettingsSchema = z
  .object({
    /** How long shutdown waits for running requests before it exits. */
    drainTimeoutMs: z.int().min(1000).max(300_000),
    /** The largest request body read, in bytes; a larger one is refused with 413 before it is parsed. */
    maxBodyBytes: z.int().min(1024).max(1_048_576),
  })
  .strict();

/** The `system.settings` value `api.idempotency`: how long a write's key is held while it runs and once it is answered. */
const idempotencySettingsSchema = z
  .object({
    /** A key claimed by a write still running is taken over by a retry after this many seconds (a crashed process). */
    inFlightSeconds: z.int().min(5).max(600),
    /** A key and its answer are kept this many seconds; the worker purges the expired. */
    retainSeconds: z.int().min(60).max(604_800),
  })
  .strict();

/** The `system.settings` value `api.shed`: when the process refuses new work. */
const shedSettingsSchema = z
  .object({
    /** Event-loop delay above which requests are refused. */
    maxEventLoopDelayMs: z.int().min(10).max(10_000),
    maxHeapUsedBytes: z.int().min(64_000_000),
    /** Requests waiting for a database connection above which requests are refused. */
    maxPoolWaiting: z.int().min(0).max(10_000),
    retryAfterSeconds: z.int().min(1).max(60),
  })
  .strict();

const bucketSchema = z.object({ perMinute: z.int().min(1).max(100_000), burst: z.int().min(1).max(10_000) }).strict();

/** The `system.settings` value `api.gate`: rate limits and session lifetime. */
const gateSettingsSchema = z
  .object({
    /** Per client address, for callers without a session. */
    public: bucketSchema,
    /** Per principal, for callers with a session. */
    private: bucketSchema,
    readCost: z.int().min(1).max(1000),
    writeCost: z.int().min(1).max(1000),
    /** The cost of the operations that spend more than a read or write, by operation id. */
    costs: z.record(z.string(), z.int().min(1).max(1000)),
    sessionIdleMs: z.int().min(60_000),
    sessionAbsoluteMs: z.int().min(60_000),
  })
  .strict()
  .refine(
    (gate) => {
      const maxCost = Math.min(gate.public.burst, gate.private.burst);
      return [gate.readCost, gate.writeCost, ...Object.values(gate.costs)].every((cost) => cost <= maxCost);
    },
    { message: 'Request costs must not exceed either burst' },
  );

/** The `system.settings` value `api.account`: who may sign in, and the consent texts the app is gated on. */
const accountSettingsSchema = z
  .object({
    /** False: only an invited or allowed account signs in. Opening access is flipped here at launch. */
    open: z.boolean(),
    /** The consent texts every account must have accepted, by version; a new version asks again. */
    consents: z
      .array(
        z
          .object({
            kind: z.enum(CONSENT_KINDS),
            // A short code: the audit record of an acceptance holds it as written.
            version: z.string().regex(/^[A-Za-z0-9_.:-]{1,32}$/),
            url: z.string().regex(/^\/(?!\/)/),
          })
          .strict(),
      )
      .max(5),
  })
  .strict();

/** The `system.settings` value `api.cache`: the in-process response cache. */
const cacheSettingsSchema = z
  .object({
    maxBytes: z.int().min(1_000_000),
    compressMinBytes: z.int().min(0),
    /** Maximum number of distinct keys building concurrently; excess misses are refused (503). */
    maxInFlight: z.int().min(1).max(10_000).default(1024),
  })
  .strict();

const defaultSwapGasUnits = {
  'ethereum/uniswap/v2': 107_056,
  'ethereum/pancake/v3': 370_867,
  'base/uniswap/v3': 140_731,
  'base/aerodrome/v2': 224_358,
};

/** The `system.settings` value `api.alerts`: what one account may keep. */
const alertsSettingsSchema = z.object({
  /** Alert rules an account may have at once; a deleted rule does not count. */
  maxRules: z.int().min(1).max(1_000),
});

/** The `system.settings` value `api.telegram`: how long a code that links a Telegram chat stays valid. */
const telegramSettingsSchema = z.object({
  linkSeconds: z.int().min(60).max(3_600),
});

/** The `system.settings` value `api.quote`: the figures a swap or deposit quote is built with. */
const quoteSettingsSchema = z
  .object({
    /** The slippage `auto` stands for, in percent, by the token's category; the decision of the maintainers. */
    autoSlippagePercent: z
      .object(
        Object.fromEntries(TOKEN_CATEGORIES.map((category) => [category, decimal])) as Record<
          (typeof TOKEN_CATEGORIES)[number],
          typeof decimal
        >,
      )
      .strict(),
    /**
     * Gas units of one swap by `chain/protocol/variant` (slugs). A pair with no entry has no network cost figure: the
     * quote says unavailable, never a guess. The defaults are the median gasUsed of recorded single-swap receipts.
     */
    swapGasUnits: z
      .record(
        z
          .string()
          .max(128)
          .regex(/^[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+$/),
        z.int().min(21_000).max(30_000_000),
      )
      .refine((units) => Object.keys(units).length <= 256, { message: 'At most 256 swap gas entries are allowed' })
      .default(defaultSwapGasUnits),
  })
  .strict()
  .refine(
    ({ autoSlippagePercent }) =>
      Object.values(autoSlippagePercent).every((value) => {
        try {
          const ratio = parseRatio(value);
          return compareRatios(ratio, parseRatio('0.01')) >= 0 && compareRatios(ratio, parseRatio('50')) <= 0;
        } catch {
          return false;
        }
      }),
    { message: 'Auto slippage must lie between 0.01 and 50 percent, as a user’s own setting does' },
  );

/** The `system.settings` value `api.log`: which access lines are kept. */
const logSettingsSchema = z
  .object({
    /** A successful read is logged one time in this many; errors, throttled requests and writes always. */
    readSampleOneIn: z.int().min(1).max(10_000),
  })
  .strict();

/** The `system.settings` value `api.cors`: how the web origin's preflights are answered. */
const corsSettingsSchema = z
  .object({
    /** How long a browser may keep the answer to a preflight. */
    maxAgeSeconds: z.int().min(0).max(86_400),
  })
  .strict();

/** The `system.settings` value `api.csp`: the endpoint that receives the browser's CSP violation reports. */
const cspSettingsSchema = z
  .object({
    /** Reports kept in one minute by this process; the rest are dropped unread, so a flood costs nothing. */
    maxPerMinute: z.int().min(1).max(10_000),
    /** The largest report body read, in bytes. */
    maxBytes: z.int().min(256).max(65_536),
  })
  .strict();

/** The `system.settings` value `api.network`: when a network figure is called stale. */
const networkSettingsSchema = z
  .object({
    /** A price, gas figure or latency older than this many seconds is `stale`. */
    staleAfterSeconds: z.int().min(1).max(86_400),
  })
  .strict();

/** The `system.settings` value `api.portfolio`: how an account's open positions are shown. */
const portfolioSettingsSchema = z
  .object({
    /** A position whose pool price is within this many percent of its range's width from an end is `near-edge`. */
    nearEdgePercent: z.int().min(1).max(50),
    /** The positions of a page when the caller names no limit, and the most a caller may ask for. */
    positionsPage: z.object({ default: z.int().min(1).max(100), max: z.int().min(1).max(100) }).strict(),
  })
  .strict();

/** The `system.settings` value `api.market`: when a stored market figure is called stale. */
const marketSettingsSchema = z
  .object({
    /** A card or window figure older than this many seconds is `stale`. */
    staleAfterSeconds: z.int().min(1).max(86_400),
    /** A token's security read older than this many seconds is `stale`; the checkers re-read within a week. */
    securityStaleAfterSeconds: z.int().min(1).max(31_536_000).default(1_209_600),
    /** A display-currency rate older than this many seconds is `stale`; the worker reads rates hourly. */
    ratesStaleAfterSeconds: z.int().min(1).max(604_800).default(7200),
    /** How many days `getPoolAnalytics` lists. */
    analyticsDays: z.int().min(1).max(90),
    /** Decimal places a candle price is written with, toward zero. */
    candlePlaces: z.int().min(0).max(30).default(18),
    /** The most swaps one page of second candles reads; a page over it drops its oldest seconds. */
    secondsMaxSwaps: z.int().min(1000).max(1_000_000),
    /** How many days of swaps are kept, so how far back second candles reach; at most the swaps' retention. */
    swapDays: z.int().min(1).max(30),
    /** How many ticks one bin of a pool's depth spans; 100 ticks are about one percent of price. */
    depthBinTicks: z.int().min(1).max(10_000).default(100),
    /** Bins either side of the one the price is in; the answer holds twice this plus one. */
    depthBinsEachSide: z.int().min(0).max(99).default(70),
    /** Decimal places a depth price and USD value are written with, toward zero. */
    depthPlaces: z.int().min(0).max(30).default(18),
  })
  .strict();

/** The `system.settings` value `api.live`: the limits of a live WebSocket. */
const liveSettingsSchema = z
  .object({
    /** Open sockets one caller (a session's principal, else an address) may hold on one process. */
    maxSocketsPerCaller: z.int().min(1).max(100),
    /** Open sockets on one process, whoever holds them; past it a new socket is closed with 1013. */
    maxSockets: z.int().min(1).max(1_000_000),
    /** A socket is closed with 4000 after this long (at most the timer limit); the web reconnects and resubscribes. */
    maxLifeMs: z.int().min(60_000).max(2_147_483_647),
    /** Decimal places a live USD price is written with, toward zero. */
    usdPlaces: z.int().min(0).max(30).default(18),
    /** The one timer of a process sends what is pending this often; read once when the server starts. */
    tickMs: z.int().min(10).max(5000),
    /** Hidden tabs get a frame every this many ticks. */
    hiddenEveryTicks: z.int().min(1).max(1000),
    /** A Redis subscription is released this long after its last watcher left, so a tab changing pool does not churn it. */
    releaseAfterMs: z.int().min(1000).max(3_600_000),
    /** A ping this often; a peer that has not answered the last one is closed. Under the edge's idle timeout. */
    pingIntervalMs: z.int().min(100).max(60_000),
    maxFramesPerSecond: z.int().min(1).max(1000),
    /** Larger client frames are never read into memory. Read once when the server starts: a change takes effect on restart. */
    maxFrameBytes: z.int().min(256).max(65_536),
    /** A socket is closed with 1013 past `hardBytes` buffered, or past `softBytes` for `softMs` without a break. */
    slow: z
      .object({
        hardBytes: z.int().min(1024),
        softBytes: z.int().min(1024),
        softMs: z.int().min(100),
      })
      .strict()
      .refine((slow) => slow.softBytes <= slow.hardBytes, { message: 'softBytes must not exceed hardBytes' }),
  })
  .strict();

/** The `system.settings` value `api.attention`: how the api keeps pools hot and asks for stale figures. */
const attentionSettingsSchema = z
  .object({
    /** A viewed pool's heartbeat repeats this often. */
    heartbeatMs: z.int().min(1000).max(300_000),
    /** A heartbeat holds the hot level this long, so a lost heartbeat expires on its own. */
    holdMs: z.int().min(2000).max(3_600_000),
    /** Due members written in one Redis call. */
    markBatch: z.int().min(1).max(5000),
    /** A search result whose figures are older than this has its pool asked for. */
    staleAfterMs: z.int().min(1000).max(86_400_000),
    /** A pool a search asked for is not asked for again within this time. */
    suppressMs: z.int().min(1000).max(3_600_000),
    /** The pools one user's searches may ask for each minute. */
    marksPerMinute: z.int().min(1).max(10_000),
  })
  .strict()
  .refine((attention) => attention.heartbeatMs < attention.holdMs, {
    message: 'a heartbeat must repeat before the level it holds expires',
  });

/**
 * The `system.settings` value `api.preferences`: what an account's settings are before the user changes them, and the
 * range or options each may take. A change outside a range is refused; a user's row holds only what they changed.
 */
const preferencesSettingsSchema = z
  .object({ defaults: settingsSchema, bounds: settingsDocumentSchema.shape.bounds })
  .strict()
  .refine(
    ({ defaults, bounds }) =>
      Object.entries(bounds).every(([field, bound]) => {
        const key = field as keyof typeof defaults;
        return (
          !('min' in bound) ||
          typeof defaults[key] !== 'string' ||
          settingsSchema.shape[key].safeParse(bound.min).success
        );
      }),
    { message: 'Numeric bounds require a decimal-valued string preference' },
  )
  .refine(
    ({ defaults, bounds }) =>
      Object.entries(bounds).every(([field, bound]) => {
        if (!Object.hasOwn(settingsSchema.shape, field)) return false;
        if (!('options' in bound)) return true;
        if (!Object.hasOwn(settingsSchema.shape, field)) return false;
        const key = field as keyof typeof defaults;
        const accepted = bound.options.every(
          (option) => settingsSchema.shape[key].safeParse(key === 'deadlineSeconds' ? Number(option) : option).success,
        );
        return accepted && bound.options.includes(String(defaults[key]));
      }),
    { message: 'Every option must be a value the preference accepts, and the default must be one of them' },
  )
  .refine(
    ({ bounds }) =>
      Object.values(bounds).every((bound) => {
        if (!('min' in bound)) return true;
        try {
          return compareRatios(parseRatio(bound.min), parseRatio(bound.max)) <= 0;
        } catch {
          return false;
        }
      }),
    { message: 'Numeric bounds must be decimal strings with min no greater than max' },
  );

export const settingsSchemas = {
  'api.runtime': runtimeSettingsSchema,
  'api.shed': shedSettingsSchema,
  'api.idempotency': idempotencySettingsSchema,
  'api.gate': gateSettingsSchema,
  'api.account': accountSettingsSchema,
  'api.preferences': preferencesSettingsSchema,
  'api.cache': cacheSettingsSchema,
  'api.alerts': alertsSettingsSchema,
  'api.telegram': telegramSettingsSchema,
  'api.quote': quoteSettingsSchema,
  'api.log': logSettingsSchema,
  'api.cors': corsSettingsSchema,
  'api.csp': cspSettingsSchema,
  'api.network': networkSettingsSchema,
  'api.market': marketSettingsSchema,
  'api.portfolio': portfolioSettingsSchema,
  'api.live': liveSettingsSchema,
  'api.attention': attentionSettingsSchema,
} as const;

export type ApiSettings = { [K in keyof typeof settingsSchemas]: z.infer<(typeof settingsSchemas)[K]> };

/** The limits of `api.shed` and `api.gate` are accepted defaults pending measurement. */
export const defaultSettings = {
  'api.runtime': { drainTimeoutMs: 25_000, maxBodyBytes: 262_144 },
  'api.idempotency': { inFlightSeconds: 60, retainSeconds: 86_400 },
  'api.shed': { maxEventLoopDelayMs: 300, maxHeapUsedBytes: 1_500_000_000, maxPoolWaiting: 20, retryAfterSeconds: 1 },
  'api.log': { readSampleOneIn: 100 },
  'api.cors': { maxAgeSeconds: 600 },
  'api.csp': { maxPerMinute: 120, maxBytes: 8192 },
  'api.network': { staleAfterSeconds: 120 },
  'api.market': {
    staleAfterSeconds: 900,
    securityStaleAfterSeconds: 1_209_600,
    ratesStaleAfterSeconds: 7200,
    analyticsDays: 30,
    candlePlaces: 18,
    secondsMaxSwaps: 50_000,
    swapDays: 30,
    depthBinTicks: 100,
    depthBinsEachSide: 70,
    depthPlaces: 18,
  },
  'api.attention': {
    heartbeatMs: 20_000,
    holdMs: 60_000,
    markBatch: 500,
    staleAfterMs: 900_000,
    suppressMs: 30_000,
    marksPerMinute: 60,
  },
  'api.live': {
    maxSocketsPerCaller: 8,
    maxSockets: 10_000,
    tickMs: 100,
    usdPlaces: 18,
    hiddenEveryTicks: 10,
    releaseAfterMs: 30_000,
    maxLifeMs: 3_600_000,
    pingIntervalMs: 30_000,
    maxFramesPerSecond: 20,
    maxFrameBytes: 4096,
    slow: { hardBytes: 4_194_304, softBytes: 1_048_576, softMs: 5000 },
  },
  'api.account': { open: false, consents: [] },
  'api.alerts': { maxRules: 100 },
  'api.portfolio': { nearEdgePercent: 10, positionsPage: { default: 20, max: 100 } },
  'api.telegram': { linkSeconds: 600 },
  'api.preferences': {
    defaults: {
      slippagePercent: 'auto',
      swapSlippagePercent: 'auto',
      maxSwapLossPercent: '0.5',
      priceImpactPercent: '3',
      deadlineSeconds: 60,
      abortOnTickDrift: true,
      priority: 'standard',
      maxGasUsd: '5',
      gasReserve: null,
      autoWrapNative: true,
      zapAutoBalance: true,
      exitAsset: 'auto',
      confirmTransactions: true,
      displayCurrency: 'USD',
      explorers: {},
      alerts: { outOfRange: true, nearEdge: true, feesReady: false, transactions: true },
      pairInversions: {},
    },
    bounds: {
      slippagePercent: { min: '0.01', max: '50' },
      swapSlippagePercent: { min: '0.01', max: '50' },
      maxSwapLossPercent: { min: '0.01', max: '10' },
      priceImpactPercent: { min: '0.01', max: '50' },
      maxGasUsd: { min: '0.01', max: '1000' },
      deadlineSeconds: { options: ['30', '60', '120', '300'] },
      priority: { options: ['standard', 'fast', 'turbo'] },
      exitAsset: { options: ['auto', 'native', 'stable'] },
    },
  },
  'api.cache': { maxBytes: 64_000_000, compressMinBytes: 1024, maxInFlight: 1024 },
  'api.quote': {
    autoSlippagePercent: { pegged: '0.1', high: '0.5', mid: '1', low: '2', micro: '5', fresh: '5' },
    swapGasUnits: defaultSwapGasUnits,
  },
  'api.gate': {
    public: { perMinute: 120, burst: 30 },
    private: { perMinute: 300, burst: 60 },
    readCost: 1,
    writeCost: 2,
    costs: { createSession: 10, searchPools: 2, quoteSwap: 5, quoteZap: 5, submitOperation: 10, confirmOperation: 5 },
    sessionIdleMs: 7 * 86_400_000,
    sessionAbsoluteMs: 30 * 86_400_000,
  },
} satisfies ApiSettings;
