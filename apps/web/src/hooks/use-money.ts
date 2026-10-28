'use client';

import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { queryKeys } from '@/api';
import { fetchRates, loadRates, type Money, saveRates, USD, WRITTEN } from '@/lib/fx';
import { usePreferences } from '@/providers/preferences';

/** Every source publishes once a day: an hour between reads keeps a rate at most an hour behind its source. */
const HOUR_MS = 3_600_000;

/**
 * The exchange rates from USD. They are read only while a currency other than USD is chosen, once an hour while the tab
 * is visible, and the last answer is kept in this browser so a reload inside the hour sends nothing. One request serves
 * every reader. The sources fall back to each other inside one read, so the query itself does not retry.
 */
export function useRates(enabled = true) {
  return useQuery({
    queryKey: queryKeys.fx(),
    queryFn: async ({ signal }) => {
      const rates = await fetchRates(signal);
      saveRates(rates, Date.now());
      return rates;
    },
    enabled,
    initialData: () => loadRates()?.rates,
    initialDataUpdatedAt: () => loadRates()?.readAt,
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
  const rate = currency === 'usd' ? null : (data?.rates[currency] ?? null);
  return useMemo(() => (currency !== 'usd' && rate ? { currency, ...WRITTEN[currency], rate } : USD), [currency, rate]);
}
