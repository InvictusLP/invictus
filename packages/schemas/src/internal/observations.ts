// What a provider adapter returns: a value with its source and time, or the reason there is none (etl.md §3.4).
import { z } from 'zod';
import { unixSeconds } from '../common.ts';

export const PROVIDER_IDS = [
  'codex',
  'mobula',
  'geckoterminal',
  'dexscreener',
  'coingecko',
  'coinmarketcap',
  'goplus',
  'rugcheck',
  'honeypot',
  'jupiter',
  'token-lists',
  'trust-wallet',
  'exchangerate-api',
  'frankfurter',
  'exchange-api',
] as const;
export const providerId = /* @__PURE__ */ z.enum(PROVIDER_IDS);
export type ProviderId = z.infer<typeof providerId>;

/** A provider's value, with where and when it was read. `providerTime` is the provider's own timestamp, if it gives one. */
export const observed = <T extends z.ZodType>(value: T) =>
  z.strictObject({
    value,
    source: providerId,
    observedAt: unixSeconds,
    providerTime: unixSeconds.optional(),
  });

/** No value, and why; never read as zero. */
export const unavailable = /* @__PURE__ */ z.strictObject({ unavailable: z.string().min(1).max(200) });

/** The only shape a provider adapter returns. */
export const observation = <T extends z.ZodType>(value: T) => z.union([observed(value), unavailable]);
