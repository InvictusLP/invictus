import { inboxPageSchema, inboxUnreadSchema } from '@invictus/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, laneOptions, newestFirst, patch, queryKeys } from '@/api';
import { useAccountId } from '@/providers/auth';
import { type Alert, fromServer } from '../model/inbox';

const NONE: readonly Alert[] = [];

/**
 * The notifications the API kept for the account (`GET /v1/me/inbox`, newest first) and how many are unread, and the
 * way to mark them read (`PATCH /v1/me/inbox`); the list is then read again, so the bell shows what the API holds.
 */
export const useServerInbox = () => {
  const account = useAccountId();
  const client = useQueryClient();
  const key = queryKeys.inbox(account ?? '');
  const page = useQuery({
    enabled: account !== null,
    queryKey: key,
    queryFn: ({ signal }) => get('/v1/me/inbox', inboxPageSchema, { signal }),
    structuralSharing: newestFirst,
    ...laneOptions('dormant'),
  });
  const mark = useMutation({
    mutationFn: (body: { ids: string[] } | { all: true }) =>
      patch('/v1/me/inbox', body, inboxUnreadSchema, { idempotencyKey: `inbox-${crypto.randomUUID()}` }),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  return {
    alerts: page.data ? page.data.items.map(fromServer) : NONE,
    unread: page.data?.unread ?? 0,
    markRead: (id: string) => mark.mutate({ ids: [id] }),
    markAllRead: () => mark.mutate({ all: true }),
  };
};
