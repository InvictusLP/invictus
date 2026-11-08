'use client';

import { type SettingsDocument, settingsDocumentSchema } from '@invictus/contracts';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { ApiError, get, patch, queryKeys } from '@/api';
import { notices } from '@/components/ui/toast';
import { changesOf, preferencesOf } from '@/lib/account-settings';
import { useAccountId } from './auth';
import { applyPreferences, onPreferencesChange } from './preferences';

const settingsQuery = (account: string) =>
  queryOptions({
    queryKey: queryKeys.settings(account),
    queryFn: ({ signal }) => get('/v1/me/settings', settingsDocumentSchema, { signal }),
    staleTime: 5 * 60_000,
  });

/**
 * Keeps a signed-in account's settings on the API (`GET` and `PATCH /v1/me/settings`): they are read once the account
 * is known and fill the preferences, and a change of one is sent on the revision last read. Changes go one at a time,
 * so each carries the revision the one before made. A change the API refuses (a stale revision, a value out of its
 * bounds) is undone by reading the settings again: the screen shows what the API holds, never a value it refused.
 * Without a session the preferences stay in the browser.
 */
export function AccountSettings() {
  const account = useAccountId();
  const client = useQueryClient();
  const sending = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const query = useQuery({
    enabled: account !== null,
    ...settingsQuery(account ?? ''),
  });

  // What the API holds fills the preferences, unless a change of the user is still on its way.
  useEffect(() => {
    if (query.data && sending.current === 0) applyPreferences(preferencesOf(query.data.settings));
  }, [query.data]);

  useEffect(() => {
    if (account === null) return;
    const key = queryKeys.settings(account);
    return onPreferencesChange((change, after) => {
      const changes = changesOf(change, after);
      if (!changes) return;
      sending.current += 1;
      chain.current = chain.current.then(async () => {
        try {
          const { revision } = await client.fetchQuery(settingsQuery(account));
          const document = await patch('/v1/me/settings', { revision, changes }, settingsDocumentSchema, {
            idempotencyKey: `settings-${crypto.randomUUID()}`,
          });
          client.setQueryData(key, document);
        } catch (cause) {
          const reason = cause instanceof ApiError ? (cause.reason ?? cause.message) : undefined;
          notices.actionFailed('The setting was not saved', reason ?? 'Try again.');
          await client.invalidateQueries({ queryKey: key });
        } finally {
          sending.current -= 1;
          const latest = client.getQueryData<SettingsDocument>(key);
          if (sending.current === 0 && latest) applyPreferences(preferencesOf(latest.settings));
        }
      });
    });
  }, [account, client]);

  return null;
}
