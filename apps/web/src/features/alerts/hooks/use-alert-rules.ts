import { type AlertRule, alertRulePageSchema, alertRuleSchema } from '@invictus/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post, queryKeys, remove } from '@/api';
import { useAccountId } from '@/providers/auth';

/** The account's alert rules (`GET /v1/me/alerts`), the first page: an account keeps a small number of them. A bell asks only once opened. */
export const useAlertRules = (wanted = true) => {
  const account = useAccountId();
  return useQuery({
    enabled: wanted && account !== null,
    queryKey: queryKeys.alerts(account ?? ''),
    queryFn: ({ signal }) => get('/v1/me/alerts', alertRulePageSchema, { params: { limit: 100 }, signal }),
    staleTime: 15_000,
  });
};

/**
 * The changes of rules through the API. Each reads the list again when it settles, so the screen shows what the API
 * holds, and a change made on an old revision (409) shows the newer rule instead of the user's.
 */
export const useRuleChanges = () => {
  const account = useAccountId();
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.alerts(account ?? '') });
  const key = (what: string) => ({ idempotencyKey: `alert-${what}-${crypto.randomUUID()}` });
  return {
    create: useMutation({
      mutationFn: (input: Pick<AlertRule, 'kind' | 'subject' | 'condition' | 'delivery'>) =>
        post('/v1/me/alerts', input, alertRuleSchema, key('create')),
      onSettled: refresh,
    }),
    switchOn: useMutation({
      mutationFn: ({ rule, enabled }: { rule: AlertRule; enabled: boolean }) =>
        patch(
          `/v1/me/alerts/${encodeURIComponent(rule.id)}`,
          { revision: rule.revision, enabled },
          alertRuleSchema,
          key('switch'),
        ),
      onSettled: refresh,
    }),
    remove: useMutation({
      mutationFn: (rule: AlertRule) => remove(`/v1/me/alerts/${encodeURIComponent(rule.id)}`),
      onSettled: refresh,
    }),
  };
};
