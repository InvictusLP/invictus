import { accountWalletSchema } from '@invictus/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { ApiError, patch, post, queryKeys, remove } from '@/api';
import { notices } from '@/components/ui/toast';
import { useAccountId, useAuth } from '@/providers/auth';

const reasonOf = (cause: unknown) =>
  cause instanceof ApiError ? (cause.reason ?? cause.message) : 'The wallet provider did not finish.';

/**
 * Making, renaming and taking off a wallet, each through the API (`POST`, `PATCH`, `DELETE /v1/me/wallets`); the list
 * is then read again, so it shows what the API holds and never a change made up in the browser. A made wallet's key
 * stays with the wallet provider: the API is given only its id.
 */
export const useWalletEdits = () => {
  const auth = useAuth();
  const account = useAccountId();
  const client = useQueryClient();
  // Share provider creation, then keep its ID for registration retries, per account and family.
  const pending = useRef(new Map<string, string | Promise<string>>());
  const refresh = useCallback(() => {
    if (account === null) return;
    void client.invalidateQueries({ queryKey: queryKeys.wallets(account) });
    void client.invalidateQueries({ queryKey: ['me', account, 'portfolio'] });
  }, [client, account]);

  const create = useCallback(
    async (family: 'evm' | 'solana', name: string) => {
      if (auth.status !== 'signed-in') return null;
      const key = `${auth.account.id}/${family}`;
      try {
        let provider = pending.current.get(key);
        if (!provider) {
          provider = auth.createWallet(family).then(
            ({ privyWalletId }) => {
              pending.current.set(key, privyWalletId);
              return privyWalletId;
            },
            (cause) => {
              pending.current.delete(key);
              throw cause;
            },
          );
          pending.current.set(key, provider);
        }
        const privyWalletId = await provider;
        const wallet = await post(
          '/v1/me/wallets',
          { family, name, privyWalletId, origin: 'created' },
          accountWalletSchema,
          { idempotencyKey: `wallet-${privyWalletId}` },
        );
        if (pending.current.get(key) === privyWalletId) pending.current.delete(key);
        notices.actionConfirmed(`${wallet.name} created`);
        refresh();
        return wallet.id;
      } catch (cause) {
        notices.actionFailed(`${name} was not created`, reasonOf(cause));
        return null;
      }
    },
    [auth, refresh],
  );

  const rename = useCallback(
    async (id: string, name: string) => {
      try {
        await patch(`/v1/me/wallets/${encodeURIComponent(id)}`, { name }, accountWalletSchema, {
          idempotencyKey: `rename-${crypto.randomUUID()}`,
        });
        refresh();
      } catch (cause) {
        notices.actionFailed('The wallet was not renamed', reasonOf(cause));
      }
    },
    [refresh],
  );

  const unlink = useCallback(
    async (id: string, name: string) => {
      try {
        await remove(`/v1/me/wallets/${encodeURIComponent(id)}`);
        notices.actionConfirmed(`${name} unlinked`);
        refresh();
      } catch (cause) {
        notices.actionFailed(`${name} was not unlinked`, reasonOf(cause));
      }
    },
    [refresh],
  );

  return { create, rename, unlink };
};
