import { useQuery } from '@tanstack/react-query';
import { ApiError, get, LANES, laneOptions, newestFirst, queryKeys } from '@/api';
import { positionListSchema } from '@/internal/schemas/private';
import { useAccountId } from '@/providers/auth';

/**
 * The open positions of the account. With live updates on, read again in the `visible` lane while the page is open, so
 * price, range state, value and fees move as they do. This stands in for the private channel of the live stream,
 * which replaces it (docs/web-api.md); against the real API a poll this fast would cost too much.
 */

/** `enabled` false only listens: the answers another reader of the list asks for still arrive. */
export const usePositions = (live: boolean, enabled = true) => {
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.positions(account ?? ''),
    queryFn: ({ signal }) => get('/v1/me/positions', positionListSchema, { signal }),
    staleTime: LANES.visible.everyMs,
    ...laneOptions('visible', live),
    structuralSharing: newestFirst,
    // One more attempt, and only for a failure that may pass by itself.
    retry: (failures, error) =>
      failures < 1 && error instanceof ApiError && (error.kind === 'network' || error.kind === 'server'),
  });
};
