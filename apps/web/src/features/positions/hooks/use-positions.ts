import { positionListSchema } from '@invictus/schemas';
import { useQuery } from '@tanstack/react-query';
import { ApiError, get, LANES, laneOptions, queryKeys } from '@/api';
import { getBoundPositions } from '@/api/client';
import { positionsBindingEnabled } from '@/api/positions-binding';
import { useAuth } from '@/providers/auth';
import { newestPositions, positionRead, positionUnavailable } from '../model/availability';

/**
 * The open positions of the account. With live updates on, read again in the `visible` lane while the page is open, so
 * price, range state, value and fees move as they do. This stands in for the private channel of the live stream,
 * which replaces it (docs/web-api.md); against the real API a poll this fast would cost too much.
 */

/** `enabled` false only listens: the answers another reader of the list asks for still arrive. */
export const usePositions = (live: boolean, enabled = true) => {
  const auth = useAuth();
  const bound = positionsBindingEnabled();
  const binding = auth.status === 'signed-in' ? auth.positionsBinding : undefined;
  const account = auth.status === 'signed-in' && (!bound || binding) ? auth.account.id : null;
  const result = useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.positions(account ?? ''),
    queryFn: (context) =>
      positionRead(
        context,
        bound
          ? getBoundPositions(positionListSchema, binding, context.signal)
          : get('/v1/me/positions', positionListSchema, { signal: context.signal }),
      ),
    staleTime: LANES.visible.everyMs,
    ...laneOptions('visible', live),
    structuralSharing: newestPositions,
    // One more attempt, and only for a failure that may pass by itself.
    retry: (failures, error) =>
      failures < 1 &&
      !positionUnavailable(error) &&
      error instanceof ApiError &&
      (error.kind === 'network' || error.kind === 'server'),
  });
  // Never keep rendering previously accepted private values after the guard stops accepting this session.
  return bound && result.isError
    ? ({ ...result, data: undefined, isLoadingError: true, isRefetchError: false } as const)
    : result;
};
