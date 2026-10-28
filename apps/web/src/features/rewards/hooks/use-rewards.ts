import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ApiError, get, queryKeys } from '@/api';
import { leaderboardPageSchema, referredPageSchema, rewardsSchema } from '@/internal/schemas/private';
import { useAccountId } from '@/providers/auth';

/**
 * These are stored values that change when a fee is booked or a snapshot is taken, not live prices, so an answer is
 * used for a minute. One more attempt, and only for a failure that may pass by itself.
 */
const stored = {
  staleTime: 60_000,
  retry: (failures: number, error: unknown) =>
    failures < 1 && error instanceof ApiError && (error.kind === 'network' || error.kind === 'server'),
} as const;

/**
 * The summary of the account: tier, points, quests, the referral program and what can be claimed. The Profile and
 * Benefits views share it; `enabled` is false while neither is on screen, so only the view shown is asked for.
 */
export const useRewards = (enabled = true) => {
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.rewards(account ?? '', 'summary', {}),
    queryFn: ({ signal }) => get('/v1/me/rewards', rewardsSchema, { signal }),
    ...stored,
  });
};

/** A page of the people the user referred, by the cursor the page before gave. */
export const useReferred = (cursor: string | null, enabled = true) => {
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.rewards(account ?? '', 'referred', { cursor: cursor ?? '' }),
    queryFn: ({ signal }) => get('/v1/me/rewards/referred', referredPageSchema, { params: { cursor }, signal }),
    placeholderData: keepPreviousData,
    ...stored,
  });
};

/** A page of the leaderboard snapshot, after the rank the cursor names; the first page without one. */
export const useLeaderboard = (cursor: string | null, enabled = true) => {
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.rewards(account ?? '', 'leaderboard', { cursor: cursor ?? '' }),
    queryFn: ({ signal }) => get('/v1/me/rewards/leaderboard', leaderboardPageSchema, { params: { cursor }, signal }),
    placeholderData: keepPreviousData,
    ...stored,
  });
};
