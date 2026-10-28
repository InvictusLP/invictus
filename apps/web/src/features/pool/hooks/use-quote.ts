import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { z } from 'zod';
import { ApiError, get, pollEvery, queryKeys } from '@/api';
import { useAttention, useSettled } from '@/hooks';
import type { PoolPathIdentity } from '@/internal/schemas/public';
import { poolKeyOf, poolPath } from '../model/listed';
import type { PoolLive } from '../model/live';

/** How long typing has to pause before a quote is asked for. */
const PAUSE_MS = 350;
/**
 * ADR-0189 (owner, 2026-10-22): a shown quote is asked again every 15 seconds; it stops when the tab is hidden or the
 * user is idle for 60 seconds, and the page then offers to refresh it. The quote holds 20 seconds (`expiresAt`): an
 * older one is not signed. The refresh does not follow the price (owner, 2026-10-22: "15 seconds is enough, as long
 * as it refreshes"); instead the quote is asked once more when the user sends (`latest`), so what is sent is current.
 *
 * One clock (owner, 2026-10-22: the timer and the refresh did not agree): the next ask is `refreshAt`, on the
 * browser's own clock from the moment the answer came, and the panel counts down to exactly that.
 */
const SWAP_GAP_MS = 2000;
export const QUIET_MS = 15_000;
const IDLE_MS = 60_000;

/** The pool's live price, as its live state holds it, or null while it is not known. */
export function useLivePrice(identity: PoolPathIdentity) {
  const client = useQueryClient();
  const key = queryKeys.poolLive(poolKeyOf(identity));
  // The live stream writes this entry; this only reads it, as `usePoolLive` does.
  const { data } = useQuery<PoolLive | null, Error, number | null>({
    queryKey: key,
    queryFn: () => client.getQueryData<PoolLive>(key) ?? null,
    enabled: false,
    staleTime: Number.POSITIVE_INFINITY,
    select: (state) =>
      state && (state.price.status === 'ok' || state.price.status === 'stale') ? Number(state.price.value) : null,
  });
  return data ?? null;
}

/**
 * A quote of the pool (`zap-quote`, `swap-quote`), asked once typing pauses and kept current by ADR-0189: every 15 s
 * at `refreshAt`, and not while the user is away. Once
 * away, it stays `paused` until `resume`, or until the question changes. `expired` is true once the quote is past
 * its `expiresAt`, so a panel never sends one older than its signing window. `query` null asks for nothing; a
 * refusal (400, 409) is not tried again: the same question gets the same answer.
 *
 * `drift` tells a question that changed only because the price moved (a range that follows it) from one the user
 * changed. The quote keeps the rhythm of the backend's (owner, 2026-10-23: no new quote on a small move of the price):
 * a drifted question waits for the next 15 s ask, or for `latest` and `resume`, which ask it as it is then.
 */
export function useQuote<T extends { expiresAt: number }>(
  identity: PoolPathIdentity,
  route: 'zap-quote' | 'swap-quote',
  schema: z.ZodType<T>,
  query: Record<string, string> | null,
  drift?: (asked: Record<string, string>, next: Record<string, string>) => boolean,
) {
  const client = useQueryClient();
  const textOf = (question: Record<string, string> | null) =>
    question ? new URLSearchParams(question).toString() : null;
  // The question the quote answers: the user's latest one, or an older one the price alone has moved away from.
  const [asked, setAsked] = useState(query);
  const now = textOf(query);
  const drifted = query !== null && asked !== null && now !== textOf(asked) && (drift?.(asked, query) ?? false);
  if (!drifted && now !== textOf(asked)) setAsked(query);
  const text = drifted ? textOf(asked) : now;
  const settled = useSettled(text, PAUSE_MS);
  const present = useAttention(IDLE_MS);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!present) setPaused(true);
  }, [present]);
  // A new question is the user's doing: it is asked at once and refreshes again.
  const [resumed, setResumed] = useState(settled);
  if (resumed !== settled) {
    setResumed(settled);
    setPaused(false);
  }
  const live = !paused && present;

  const keyOf = (question: string | null) => [...queryKeys.pool(poolKeyOf(identity)), route, question] as const;
  const ask = (question: string | null, signal: AbortSignal) =>
    get(`${poolPath(identity)}/${route}`, schema, {
      params: Object.fromEntries(new URLSearchParams(question ?? '')),
      signal,
    });
  const result = useQuery({
    queryKey: keyOf(settled),
    queryFn: ({ signal }) => ask(settled, signal),
    enabled: settled !== null,
    placeholderData: keepPreviousData,
    staleTime: SWAP_GAP_MS,
    // The quiet refresh is timed below, on the panel's own clock; only a failing quote polls here, slower, and one
    // with no answer stops (`pollEvery`).
    refetchInterval: (state) =>
      state.state.status === 'error' ? pollEvery(live ? QUIET_MS : false, state.state) : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: live ? ('always' as const) : false,
    retry: (failures, error) =>
      failures < 1 && error instanceof ApiError && (error.kind === 'network' || error.kind === 'server'),
  });

  const { refetch, dataUpdatedAt } = result;
  // Asks again: the question as it is now, when the price has moved it, else the same one.
  const again = () => {
    if (drifted) setAsked(query);
    else void refetch();
  };
  // The next quiet ask: 15 s after the answer on screen, while the user is here.
  const refreshAt = live && settled !== null && dataUpdatedAt > 0 ? dataUpdatedAt + QUIET_MS : null;
  // Each answer is asked again once: a moved question's own answer sets the next time.
  const asks = useRef<number | null>(null);
  // The timer is set by the answer, and asks what is current when it goes.
  const askAt = useEffectEvent((at: number) => {
    asks.current = at;
    again();
  });
  useEffect(() => {
    if (refreshAt === null || asks.current === refreshAt) return;
    const timer = window.setTimeout(() => askAt(refreshAt), Math.max(0, refreshAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [refreshAt]);

  // The quote expires on its own clock, so the panel learns it without a render of its own.
  const expiresAt = result.data?.expiresAt ?? null;
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (expiresAt === null) return setExpired(false);
    const left = expiresAt * 1000 - Date.now();
    setExpired(left <= 0);
    if (left <= 0) return;
    const timer = window.setTimeout(() => setExpired(true), left);
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  const resume = () => {
    setPaused(false);
    again();
  };
  // The quote asked again now, for the moment the user sends: the answer to the question as it is now (moved with the
  // price, if it was), or undefined when there is none.
  const latest = async () => {
    setPaused(false);
    let data: T | undefined;
    if (drifted && now !== null) {
      setAsked(query);
      data = await client.fetchQuery({ queryKey: keyOf(now), queryFn: ({ signal }) => ask(now, signal), staleTime: 0 });
    } else data = (await refetch()).data;
    return data && data.expiresAt * 1000 > Date.now() ? data : undefined;
  };
  return {
    ...result,
    waiting: text !== settled,
    idle: text === null,
    paused: !live,
    expired,
    resume,
    latest,
    refreshAt,
  };
}
