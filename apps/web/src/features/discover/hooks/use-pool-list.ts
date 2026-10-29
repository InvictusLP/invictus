import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { ApiError, get, LANES, laneOptions, newestFirst, queryKeys } from '@/api';
import { poolFacetsSchema, poolPageSchema } from '@/internal/schemas/public';
import { usePreferences } from '@/providers/preferences';

/** The rows of one page of the list. */
export const PAGE_SIZE = 25;
/** How long a page read ahead stays fresh: the pace of the rows on screen (the `visible` lane). */
const REFRESH_MS = LANES.visible.everyMs;

/** A query as it is sent: every value already text or a number, a list already joined by commas. */
type Params = Record<string, string | number | undefined>;

// One more attempt, and only for a failure that may pass by itself. A limit is not asked again at once, and a refused
// request or an answer of the wrong shape cannot succeed the second time. The failure is then shown.
const retry = (failures: number, error: unknown) =>
  failures < 1 && error instanceof ApiError && (error.kind === 'network' || error.kind === 'server');

const pageQuery = (params: Params, cursor: string | undefined) => ({
  queryKey: [...queryKeys.pools(params), cursor ?? null],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    get('/v1/pools', poolPageSchema, { params: { ...params, cursor, limit: PAGE_SIZE }, signal }),
});

/**
 * One page of the pool list: one request, and the same request again in the `visible` lane (P2) while live updates
 * are on, and at once when the tab is shown again or the network comes back, so a ranking that changed meanwhile is
 * never left on screen as it was (owner, 2026-10-15: the ranking must change without a reload). An answer that
 * arrives after a newer one is dropped (`newestFirst`). A page is found by the cursor the page before it gave, never
 * by a row offset.
 */
export function usePoolPage(params: Params, cursor: string | undefined) {
  const { live } = usePreferences();
  return useQuery({
    ...pageQuery(params, cursor),
    // The rows stay on screen while another page, tab, timeframe or sort is on its way, instead of blinking away.
    placeholderData: keepPreviousData,
    ...laneOptions('visible', live),
    structuralSharing: newestFirst,
    retry,
  });
}

/**
 * Reads a page ahead of the click that asks for it, when the pointer or the focus reaches its step: the page is then
 * there when it is opened. An answer that is still fresh is not asked for again, so resting on the step costs one request.
 */
export function usePrefetchPoolPage(params: Params) {
  const client = useQueryClient();
  return useCallback(
    (cursor: string | undefined) => void client.prefetchQuery({ ...pageQuery(params, cursor), staleTime: REFRESH_MS }),
    [client, params],
  );
}

/**
 * What the filters can be set to for a chain and a tab, read from the pools there are. It is asked for when the
 * filters are opened, and kept for a minute: the choices do not change with every tick.
 */
export function usePoolFacets(scope: Params, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.poolFacets(scope),
    queryFn: ({ signal }) => get('/v1/pools/facets', poolFacetsSchema, { params: scope, signal }),
    enabled,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    retry,
  });
}
