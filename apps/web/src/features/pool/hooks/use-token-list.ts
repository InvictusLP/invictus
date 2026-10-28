import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, get, queryKeys } from '@/api';
import { TOKEN_QUERY_LENGTH, tokenListSchema } from '@/internal/schemas/public';

/** How long typing has to pause before a search of the registry is sent. */
const PAUSE_MS = 220;
/** How many tokens the picker lists at once. */
const SHOWN = 100;

/**
 * The tokens of the Invictus registry on a chain (`GET /v1/tokens`, a draft) that a text finds: by name, ticker or
 * address, or with no text the chain's coins first and then the most traded. A request is sent once typing pauses,
 * and an answer is kept for a minute: the registry changes slowly.
 */
export function useTokenList(chain: string, text: string, enabled = true) {
  const typed = text.trim().slice(0, TOKEN_QUERY_LENGTH);
  const [settled, setSettled] = useState(typed);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(typed), PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const query = useQuery({
    queryKey: queryKeys.tokens(chain, settled),
    queryFn: ({ signal }) =>
      get('/v1/tokens', tokenListSchema, { params: { chain, q: settled, limit: SHOWN }, signal }),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: (failures, error) => failures < 1 && error instanceof ApiError && error.kind === 'network',
  });
  return { ...query, waiting: typed !== settled };
}
