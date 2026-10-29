'use client';

import { exchangeRatesSchema } from '@invictus/contracts';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { get, queryKeys } from '@/api';
import { type Money, rateOf, USD, WRITTEN } from '@/lib/fx';
import { usePreferences } from '@/providers/preferences';

/** Every source publishes once a day: an hour between reads keeps a rate at most an hour behind the API's. */
const HOUR_MS = 3_600_000;

/**
 * The exchange rates from USD, from the API. They are read only while a currency other than USD is chosen, once an
 * hour while the tab is visible; one request serves every reader. The API reads its sources and falls back between
 * them, so the query itself does not retry.
 */
export function useRates(enabled = true) {
  return useQuery({
    queryKey: queryKeys.fx(),
    queryFn: ({ signal }) => get('/v1/rates', exchangeRatesSchema, { signal }),
    enabled,
    staleTime: HOUR_MS,
    gcTime: Number.POSITIVE_INFINITY,
    refetchInterval: HOUR_MS,
    refetchIntervalInBackground: false,
    // Only a stale answer is read again when the tab comes back.
    refetchOnWindowFocus: true,
    retry: false,
  });
}

/** How amounts are written: in the chosen currency once its rate is known, in US dollars until then. */
export function useMoney(): Money {
  const { currency } = usePreferences();
  const { data } = useRates(currency !== 'usd');
  const rate = rateOf(data, currency);
  return useMemo(() => (currency !== 'usd' && rate ? { currency, ...WRITTEN[currency], rate } : USD), [currency, rate]);
}
