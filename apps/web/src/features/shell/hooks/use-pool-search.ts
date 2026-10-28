import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ApiError, get, queryKeys } from '@/api';
import { useSettled } from '@/hooks';
import { SEARCH_QUERY_LENGTH, searchResultSchema } from '@/internal/schemas/public';

/** How long typing has to pause before a search is sent. */
const PAUSE_MS = 220;
/** How many pools a search shows (owner, 2026-10-15: ten at most). The API allows up to 20. */
const SHOWN = 10;

/**
 * The pools a text finds. A request is sent only after typing pauses, and the one it replaces is cancelled, so a
 * word of eight letters is one request and not eight (docs/web-api.md). One character is too little to search for:
 * with none, the search opens with the largest pools. An answer is kept for half a minute, so going back to a text
 * costs nothing.
 */
export function usePoolSearch(text: string, enabled: boolean) {
  const typed = text.trim().slice(0, SEARCH_QUERY_LENGTH);
  const settled = useSettled(typed, PAUSE_MS);
  const tooShort = settled.length === 1;
  const query = useQuery({
    queryKey: queryKeys.search(settled),
    queryFn: ({ signal }) => get('/v1/search', searchResultSchema, { params: { q: settled, limit: SHOWN }, signal }),
    enabled: enabled && !tooShort,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: (failures, error) => failures < 1 && error instanceof ApiError && error.kind === 'network',
  });
  return { ...query, text: settled, tooShort, waiting: typed !== settled };
}
