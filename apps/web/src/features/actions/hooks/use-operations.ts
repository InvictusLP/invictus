'use client';

import {
  isFinal,
  type Operation,
  type OperationKind,
  type OperationRequest,
  operationPageSchema,
  operationSchema,
  type Subject,
  signingPlanSchema,
} from '@invictus/schemas';
import { queryOptions, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { ApiError, get, LANES, laneOptions, post, queryKeys, remove } from '@/api';
import { notices } from '@/components/ui/toast';
import { useAccountId, useAuth } from '@/providers/auth';
import { operations, type Tracked } from '../model/operations';
import { stepUp } from '../model/step-up';
import { subjectKey } from '../model/subjects';

/** How often an operation in flight is read: the foreground `critical` lane. */
const WATCH_MS = LANES.critical.everyMs;
const NONE: readonly Tracked[] = [];

const submitStep = (id: string, index: number, answer: { bytes: string } | { txHash: string }) =>
  post(`/v1/operations/${encodeURIComponent(id)}/transactions/${index}`, answer, operationSchema, {
    idempotencyKey: `step-${id}-${index}`,
  });

/** The operations this tab sent, kept current. */
export const useTracked = () => useSyncExternalStore(operations.subscribe, operations.list, () => NONE);

const operationOptions = (account: string | null, id: string | null) =>
  queryOptions({
    queryKey: queryKeys.operation(account ?? '', id ?? ''),
    queryFn: async ({ signal }) => {
      const pending = operations.list().find((item) => item.id === id && item.account === account)?.submission;
      if (id && pending) {
        await submitStep(id, pending.index, { txHash: pending.txHash });
        operations.submitted(id, pending.index);
      }
      return get(`/v1/operations/${encodeURIComponent(id ?? '')}`, operationSchema, { signal });
    },
    enabled: id !== null && account !== null,
    refetchInterval: (query) => (query.state.data && isFinal(query.state.data.status) ? false : WATCH_MS),
    refetchIntervalInBackground: LANES.critical.background,
    refetchOnWindowFocus: (query) => !query.state.data || !isFinal(query.state.data.status),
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

/** The words and effect of an operation's progress, for its toast and its button. */
export type Progress = { progress: string; done: string; onConfirmed?: () => void };

/**
 * `POST /v1/operations`: the API builds, decodes and simulates the request and answers its review. Nothing is
 * signable yet; the one idempotency key makes a double press one operation.
 */
export function usePrepareOperation() {
  return useCallback(
    (request: OperationRequest) =>
      post('/v1/operations', request, operationSchema, { idempotencyKey: `op-${crypto.randomUUID()}` }),
    [],
  );
}

/** `DELETE /v1/operations/{id}`: closes a review the user did not confirm; an operation already signed goes on. */
export const abandonOperation = (id: string) =>
  remove(`/v1/operations/${encodeURIComponent(id)}`).catch(() => undefined);

/**
 * The user's one confirmation of a reviewed operation: `confirm` with every acknowledgement, the plan
 * checked against the review shown (`planProblem`), then each step signed in the wallet vendor and handed over in
 * order. The pending toast is at once; the watcher then reads the operation until it is final. Answers its id, or
 * null when nothing went (the toast says why; a review nothing was signed of is closed).
 */
export function useConfirmOperation() {
  const auth = useAuth();
  const client = useQueryClient();
  return useCallback(
    async (operation: Operation, acknowledged: readonly string[], words: Progress): Promise<string | null> => {
      const review = operation.review;
      if (auth.status !== 'signed-in' || !review) return null;
      const account = auth.account.id;
      const { id } = operation;
      const key = `op-${id}`;
      operations.add({
        id,
        accepted: true,
        key,
        kind: operation.kind,
        subjects: operation.subjects.map(subjectKey),
        account,
        progress: words.progress,
        done: words.done,
        ...(words.onConfirmed ? { onConfirmed: words.onConfirmed } : {}),
      });
      notices.actionPending(words.progress, key);
      let signed = 0;
      try {
        const { planProblem } = await import('../model/signing');
        // An outside send asks a step-up first, signed by the wallet the operation sends from.
        const from = operation.wallet?.slice(operation.wallet.indexOf(':') + 1);
        if (review.stepUpRequired && !from) throw new Error('The operation names no wallet to step up with');
        const stepUpId =
          review.stepUpRequired && from
            ? await stepUp({ action: 'send', operationId: id }, from, auth.signChallenge)
            : undefined;
        const plan = await post(
          `/v1/operations/${encodeURIComponent(id)}/confirm`,
          { reviewHash: review.hash, acknowledged: [...acknowledged], ...(stepUpId ? { stepUpId } : {}) },
          signingPlanSchema,
          { idempotencyKey: `confirm-${id}` },
        );
        for (const item of plan.toSign) {
          const problem = planProblem(operation, review, plan, Math.floor(Date.now() / 1000));
          if (problem) throw new Error(problem);
          const answer = await auth.sign(item);
          if ('txHash' in answer) {
            signed += 1;
            operations.pending(id, item.index, answer.txHash);
          }
          const sent = await submitStep(id, item.index, answer);
          if ('txHash' in answer) operations.submitted(id, item.index);
          else signed += 1;
          client.setQueryData(queryKeys.operation(account, id), sent);
        }
        return id;
      } catch (cause) {
        // Nothing signed: the review is closed and nothing went. Once a step is signed, the watcher says how it ends.
        if (signed > 0) return id;
        operations.remove(id);
        void abandonOperation(id);
        const reason =
          cause instanceof ApiError
            ? (cause.reason ?? 'The API did not take it')
            : cause instanceof Error
              ? cause.message
              : 'It could not be signed';
        notices.actionFailed(`${words.progress} did not start`, `${reason}. Nothing was sent.`, key);
        return null;
      }
    },
    [auth, client],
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
