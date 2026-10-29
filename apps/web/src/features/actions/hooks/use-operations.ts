'use client';

import { queryOptions, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { ApiError, get, LANES, laneOptions, post, queryKeys } from '@/api';
import { notices } from '@/components/ui/toast';
import {
  isFinal,
  type OperationKind,
  type OperationRequest,
  operationPageSchema,
  operationSchema,
  type Subject,
  subjectKey,
  subjectsOf,
} from '@/internal/schemas/private';
import { useAccountId, useAuth } from '@/providers/auth';
import { operations, type Tracked } from '../model/operations';

/** How often an operation in flight is read: the `critical` lane (P0), on even while the tab is hidden. */
const WATCH_MS = LANES.critical.everyMs;
const NONE: readonly Tracked[] = [];

/** What a caller sends: the operation as the API takes it, and the words and effect of its progress. */
export type SendRequest = {
  /** The operation as the contract takes it: one shape per kind, amounts in base units. */
  request: OperationRequest;
  progress: string;
  done: string;
  onConfirmed?: () => void;
};

/** The operations this tab sent, kept current. */
export const useTracked = () => useSyncExternalStore(operations.subscribe, operations.list, () => NONE);

const operationOptions = (account: string | null, id: string | null) =>
  queryOptions({
    queryKey: queryKeys.operation(account ?? '', id ?? ''),
    queryFn: ({ signal }) => get(`/v1/operations/${encodeURIComponent(id ?? '')}`, operationSchema, { signal }),
    enabled: id !== null && account !== null,
    refetchInterval: (query) => (query.state.data && isFinal(query.state.data.status) ? false : WATCH_MS),
    refetchIntervalInBackground: LANES.critical.background,
    staleTime: 0,
    // A missing operation will not appear by asking again; a network or server failure is tried by the next read.
    retry: (failures, error) => failures < 2 && error instanceof ApiError && error.kind !== 'rejected',
  });

/** One operation as the API reports it, read again every second until its status is final. */
export function useOperation(id: string | null) {
  return useQuery(operationOptions(useAccountId(), id));
}

/** Every accepted operation of an action, with the same polling and cache as the app's watcher. */
export function useOperations(ids: readonly string[]) {
  const account = useAccountId();
  return useQueries({ queries: ids.map((id) => operationOptions(account, id)) });
}

/**
 * Sends an operation the user confirmed: its pending toast at once, then `POST /v1/operations` with an idempotency key,
 * so a double press or a retry does it once. It answers the operation's id, or null when it could not be sent (the
 * toast then says why). From there the watcher of the app reads its status and tells how it ended.
 */
export function useSendOperation() {
  const auth = useAuth();
  const client = useQueryClient();
  const account = auth.status === 'signed-in' ? auth.account.id : null;
  return useCallback(
    async ({ request, progress, done, onConfirmed }: SendRequest): Promise<string | null> => {
      if (account === null) return null;
      const key = `op-${crypto.randomUUID()}`;
      // Its button turns from the press, not from the answer: the request itself is part of the wait.
      operations.add({
        id: key,
        accepted: false,
        key,
        kind: request.kind,
        subjects: subjectsOf(request).map(subjectKey),
        account,
        progress,
        done,
        ...(onConfirmed ? { onConfirmed } : {}),
      });
      notices.actionPending(progress, key);
      try {
        const operation = await post('/v1/operations', request, operationSchema, { idempotencyKey: key });
        client.setQueryData(queryKeys.operation(account, operation.id), operation);
        operations.accepted(key, operation.id);
        return operation.id;
      } catch (cause) {
        operations.remove(key);
        const reason =
          cause instanceof ApiError ? (cause.reason ?? 'The API did not take it') : 'The API did not take it';
        notices.actionFailed(`${progress} did not start`, `${reason}. Nothing was sent.`, key);
        return null;
      }
    },
    [account, client],
  );
}

/**
 * The account's operations, newest first (`GET /v1/operations`), of a kind or a subject (`type:id`): a pool's subject
 * also brings its zaps, the actions on the account's positions in it and its limit orders. Read with the rows of a
 * page (`visible`), and every second while one sent from this tab is still going, so its row moves with its toast.
 */
export function useOperationList(params: { kind?: OperationKind; subject?: string }) {
  const account = useAccountId();
  const going = useTracked().some((item) => !item.told);
  const query = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)) as Record<
    string,
    string
  >;
  return useQuery({
    queryKey: queryKeys.operations(account ?? '', query),
    queryFn: ({ signal }) => get('/v1/operations', operationPageSchema, { params: query, signal }),
    enabled: account !== null,
    ...laneOptions('visible'),
    ...(going ? { refetchInterval: WATCH_MS } : {}),
    placeholderData: (before) => before,
    retry: (failures, error) => failures < 1 && error instanceof ApiError && error.kind !== 'rejected',
  });
}

/** The operation in flight that acts on `subject` (`type:id`: a position, a pool, a wallet), for its button, or null. */
export function useBusy(subject: Subject, kind?: OperationKind) {
  const tracked = useTracked();
  const key = subjectKey(subject);
  return (
    tracked.find((item) => !item.told && item.subjects.includes(key) && (kind === undefined || item.kind === kind)) ??
    null
  );
}

/**
 * The operation in flight of one of `kinds` that acts on any of `subjects`, for a button that acts on several at once
 * (Claim all, Close all), or null.
 */
export function useBusyAny(subjects: readonly Subject[], kinds: readonly OperationKind[]) {
  const tracked = useTracked();
  const keys = new Set(subjects.map(subjectKey));
  return (
    tracked.find(
      (item) => !item.told && kinds.includes(item.kind) && item.subjects.some((subject) => keys.has(subject)),
    ) ?? null
  );
}
