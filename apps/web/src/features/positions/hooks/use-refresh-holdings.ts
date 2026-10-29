import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { queryKeys } from '@/api';
import { useAccountId } from '@/providers/auth';

/**
 * Reads the account's holdings again once an action on them went through: the positions, the portfolio and the
 * wallets show what the API answers next, never a change worked out in the browser.
 */
export const useRefreshHoldings = () => {
  const client = useQueryClient();
  const account = useAccountId();
  return useCallback(() => {
    if (account === null) return;
    for (const queryKey of [
      queryKeys.positions(account),
      queryKeys.wallets(account),
      ['me', account, 'portfolio'] as const,
    ])
      void client.invalidateQueries({ queryKey });
  }, [client, account]);
};
