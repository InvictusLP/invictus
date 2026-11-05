import { sessionPageSchema } from '@invictus/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, queryKeys, remove } from '@/api';
import { useAccountId } from '@/providers/auth';

/** The devices signed in to the account (`GET /v1/me/sessions`), this one marked. */
export const useSessions = () => {
  const account = useAccountId();
  return useQuery({
    enabled: account !== null,
    queryKey: queryKeys.sessions(account ?? ''),
    queryFn: ({ signal }) => get('/v1/me/sessions', sessionPageSchema, { signal }),
    staleTime: 15_000,
  });
};

/**
 * Ends one other session, or every other one, through the API; the list is then read again so it shows what the API
 * holds. Ending this session is signing out, which is `auth.signOut`.
 */
export const useEndSessions = () => {
  const account = useAccountId();
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.sessions(account ?? '') });
  const one = useMutation({
    mutationFn: (id: string) => remove(`/v1/me/sessions/${encodeURIComponent(id)}`),
    onSettled: refresh,
  });
  const others = useMutation({ mutationFn: () => remove('/v1/me/sessions'), onSettled: refresh });
  return { one, others };
};
