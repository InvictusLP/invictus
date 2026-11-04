import { type Ctx, handler, type Output } from '../../http/bind.ts';
import { figure } from '../../reads/figure.ts';

const RATES = `
SELECT currency, rate::text AS rate, extract(epoch FROM observed_at)::bigint AS at
FROM asset.fiat_rates
WHERE rate NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
ORDER BY currency
LIMIT 32`;

/** The stored rates' revision: the worker writes a row with a new observation time, and a removed row changes the count. */
const REVISION = `
SELECT coalesce(extract(epoch FROM max(observed_at))::bigint, 0)::text AS latest, count(*)::text AS rows
FROM asset.fiat_rates`;

const MAX_AGE_SECONDS = 300;

/**
 * What one US dollar is worth in each currency the worker stored. A rate is `stale` past the bound; no source is named
 * because none is stored, and the contract allows that rather than a guessed name.
 */
export const getExchangeRates = handler(
  'getExchangeRates',
  async ({ services, settings, clock }: Ctx): Promise<Output<'getExchangeRates'>> => {
    const { rows } = await services.pool.query<{ currency: string; rate: string; at: string }>(RATES);
    const fresh = { now: Math.floor(clock.now() / 1000), staleAfter: settings()['api.market'].ratesStaleAfterSeconds };
    return {
      base: 'USD',
      rates: rows.map(({ currency, rate, at }) => ({ currency, perUsd: figure(rate, at, '', fresh) })),
      source: null,
    };
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    // Short, so a rate that crosses the stale bound is not served as exact long past it by a cache downstream.
    staleWhileRevalidateSeconds: 300,
    // The revision tells a rate changed; the TTL epoch tells a rate aged past the stale bound.
    version: async ({ services, clock }) => {
      const { rows } = await services.pool.query<{ latest: string; rows: string }>(REVISION);
      return `${rows[0]?.latest}.${rows[0]?.rows}.${Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))}`;
    },
  },
);
