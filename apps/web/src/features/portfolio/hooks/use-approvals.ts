import { approvalPageSchema } from '@invictus/contracts';
import { useQuery } from '@tanstack/react-query';
import { get, queryKeys } from '@/api';
import { useAccountId } from '@/providers/auth';

/** What may spend the tokens of one wallet (`GET /v1/me/wallets/{id}/approvals`), read only while it is asked for. */
export const useApprovals = (walletId: string, enabled: boolean) => {
  const account = useAccountId();
  return useQuery({
    enabled: enabled && account !== null,
    queryKey: queryKeys.approvals(account ?? '', walletId),
    queryFn: ({ signal }) =>
      get(`/v1/me/wallets/${encodeURIComponent(walletId)}/approvals`, approvalPageSchema, { signal }),
    staleTime: 30_000,
  });
};
