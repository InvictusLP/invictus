import {
  portfolioCalendarSchema,
  portfolioHistoryPageSchema,
  portfolioPerformanceSchema,
  portfolioSummarySchema,
  positionReplaySchema,
  walletListSchema,
} from '@invictus/schemas';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ApiError, get, queryKeys } from '@/api';
import { positionRead, positionUnavailable } from '@/features/positions/model/availability';
import { useChainScope } from '@/features/shell/hooks/use-chain-scope';
import { useAccountId } from '@/providers/auth';

export type Period = '7d' | '14d' | '30d';
export type Group = 'token' | 'pair' | 'pool' | 'position';

/** How long an answer is used before it is asked for again: these figures are stored rollups, not live prices. */
const FRESH_MS = 30_000;

// One more attempt, and only for a failure that may pass by itself (as the pool list does).
const retry = (failures: number, error: unknown) =>
  failures < 1 && error instanceof ApiError && (error.kind === 'network' || error.kind === 'server');

/** The chains as the API takes them: none sent for every chain. */
const scoped = (chain: string) => (chain === 'all' ? undefined : chain);

// Each view is one request. The figures before stay on screen while another period or grouping is on its way.
const view = { staleTime: FRESH_MS, placeholderData: keepPreviousData, retry } as const;

/**
 * `enabled` is false for a view that is not on screen: only the view shown is asked for. Every view follows the
 * chains of the top bar's selector: the API adds up only the positions on those chains, and no
 * choice is every chain.
 */
export const usePortfolioSummary = (period: Period, enabled = true) => {
  const chain = useChainScope().param ?? 'all';
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.portfolio(account ?? '', 'summary', { period, chain }),
    queryFn: (context) =>
      positionRead(
        context,
        get('/v1/me/portfolio/summary', portfolioSummarySchema, {
          params: { period, chain: scoped(chain) },
          signal: context.signal,
        }),
      ),
    staleTime: FRESH_MS,
    retry: (failures, error) => !positionUnavailable(error) && retry(failures, error),
  });
};

export const usePortfolioPerformance = (period: Period, group: Group, enabled = true) => {
  const chain = useChainScope().param ?? 'all';
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.portfolio(account ?? '', 'performance', { period, group, chain }),
    queryFn: ({ signal }) =>
      get('/v1/me/portfolio/performance', portfolioPerformanceSchema, {
        params: { period, group, chain: scoped(chain) },
        signal,
      }),
    ...view,
  });
};

/**
 * The pages of the history after the first, which the performance carries with the cursor of the next. Nothing is
 * asked for until the user asks for more; a new period or grouping starts again from its own first page.
 */
export const usePortfolioHistory = (period: Period, group: Group, first: string | null, enabled: boolean) => {
  const chain = useChainScope().param ?? 'all';
  const account = useAccountId();
  return useInfiniteQuery({
    enabled: enabled && account !== null && first !== null,
    queryKey: queryKeys.portfolio(account ?? '', 'history', { period, group, chain, first: first ?? '' }),
    initialPageParam: first ?? '',
    queryFn: ({ pageParam, signal }) =>
      get('/v1/me/portfolio/history', portfolioHistoryPageSchema, {
        params: { period, group, chain: scoped(chain), cursor: pageParam },
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: FRESH_MS,
    retry,
  });
};

/** One month of the calendar. With no month, the API answers for the current one. */
export const usePortfolioCalendar = (month: string | null, enabled = true) => {
  const chain = useChainScope().param ?? 'all';
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.portfolio(account ?? '', 'calendar', { month: month ?? 'current', chain }),
    queryFn: ({ signal }) =>
      get('/v1/me/portfolio/calendar', portfolioCalendarSchema, { params: { month, chain: scoped(chain) }, signal }),
    ...view,
  });
};

/** The wallets of the account signed in; nothing is asked for without a session. */
export const useWallets = (enabled = true) => {
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.wallets(account ?? ''),
    queryFn: ({ signal }) => get('/v1/me/wallets', walletListSchema, { signal }),
    ...view,
  });
};

/**
 * The price around one closed position, for the replay of its share card. It is asked for only while that card is
 * open, and it does not change once the position is closed, so it is kept for the rest of the visit.
 */
export const usePositionReplay = (id: string | null) => {
  const account = useAccountId();
  return useQuery({
    enabled: id !== null && account !== null,
    queryKey: queryKeys.replay(account ?? '', id ?? ''),
    queryFn: ({ signal }) =>
      get(`/v1/me/positions/${encodeURIComponent(id ?? '')}/replay`, positionReplaySchema, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
    retry,
  });
};
