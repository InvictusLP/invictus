import type { PoolPathIdentity } from '@invictus/schemas';
import { isCancelledError, keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, get, pollEvery, queryKeys } from '@/api';
import { useAttention, useDebounce } from '@/hooks';
import { shownNumber } from '@/lib/measured';
import { usePreferences } from '@/providers/preferences';
import { poolKeyOf, poolPath } from '../model/listed';
import type { PoolLive } from '../model/live';

/** How long typing has to pause before a quote is asked for. */
const PAUSE_MS = 350;
/**
 * A shown quote is asked again every 15 seconds; it stops when the tab is hidden or the
 * user is idle for 60 seconds, and the page then offers to refresh it. The quote holds 20 seconds (`expiresAt`): an
 * older one is not signed. The refresh does not follow the price ("15 seconds is enough, as long
 * as it refreshes"); instead the quote is asked once more when the user sends (`latest`), so what is sent is current.
 *
 * One clock (the timer and the refresh did not agree): the next ask is `refreshAt`, on the
 * browser's own clock from the moment the answer came, and the panel counts down to exactly that.
 */
const SWAP_GAP_MS = 2000;
export const QUIET_MS = 15_000;
const IDLE_MS = 60_000;
const retry = (failures: number, error: unknown) =>
  failures < 1 && error instanceof ApiError && (error.kind === 'network' || error.kind === 'server');
const termsOf = (quote: unknown) =>
  JSON.stringify(quote, (key, value) => (['asOf', 'observedAt', 'expiresAt'].includes(key) ? undefined : value));

/** Any change of the terms, times aside. */
const termsChanged = (shown: unknown, last: unknown) => termsOf(shown) !== termsOf(last);

/** The pool's live price, as its live state holds it, or null while it is not known. */
export function useLivePrice(identity: PoolPathIdentity, detailAsOf: number) {
  const client = useQueryClient();
  const key = queryKeys.poolLive(poolKeyOf(identity));
  // The live stream writes this entry; this only reads it, as `usePoolLive` does.
  const { data } = useQuery<PoolLive | null, Error, number | null>({
    queryKey: key,
    queryFn: () => client.getQueryData<PoolLive>(key) ?? null,
    enabled: false,
    staleTime: Number.POSITIVE_INFINITY,
    select: (state) => (state && state.asOf >= detailAsOf ? shownNumber(state.price) : null),
  });
  return data ?? null;
}

/**
 * A quote of the pool (`zap-quote`, `swap-quote`), asked once typing pauses and kept current: every 15 s
 * at `refreshAt`, and not while the user is away. Once
 * away, it stays `paused` until `resume`, or until the question changes. `expired` is true once the quote is past
 * its `expiresAt`, so a panel never sends one older than its signing window. `query` null asks for nothing; a
 * refusal (400, 409) is not tried again: the same question gets the same answer.
 *
 * `intent` is what the user picked before the range followed the market. The full request still determines
 * the price and terms. Only passive price movement can wait until the next refresh.
 *
 * `needsReview` compares the quote on screen with the one `latest` brings: true when the user must see the new one.
 */
export function useQuote<T extends { expiresAt: number }>(
  identity: PoolPathIdentity,
  route: 'zap-quote' | 'swap-quote',
  schema: Parameters<typeof get<T>>[1],
  query: Record<string, string> | null,
  intent?: string,
  needsReview: (shown: T, last: T) => boolean = termsChanged,
) {
  const client = useQueryClient();
  const pool = poolKeyOf(identity);
  const { priceImpactPercent, maxGasUsd, confirmTransactions, gasReserve } = usePreferences();
  const now = query ? new URLSearchParams(query).toString() : null;
  const edit = now === null ? null : (intent ?? now);
  const [asked, setAsked] = useState({ pool, edit, text: now });
  const changed = pool !== asked.pool || edit !== asked.edit;
  if (changed) setAsked({ pool, edit, text: now });
  const text = changed ? now : asked.text;
  const drifted = text !== now;
  const settled = useDebounce(text, PAUSE_MS);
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

  const waiting = text !== settled;
  const ask = (question: string | null, signal: AbortSignal) =>
    get(`${poolPath(identity)}/${route}`, schema, {
      params: Object.fromEntries(new URLSearchParams(question ?? '')),
      signal,
    });
  const result = useQuery({
    queryKey: [...queryKeys.pool(pool), route, settled],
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
    retry,
  });

  const input = useMemo(
    () =>
      live && !result.isPaused && edit !== null
        ? { pool, route, edit, priceImpactPercent, maxGasUsd, confirmTransactions, gasReserve }
        : null,
    [live, result.isPaused, pool, route, edit, priceImpactPercent, maxGasUsd, confirmTransactions, gasReserve],
  );
  const active = useRef({ input, now });
  useLayoutEffect(() => {
    active.current = { input, now };
    return () => {
      active.current = { input: null, now: null };
    };
  }, [input, now]);

  const { refetch, dataUpdatedAt } = result;
  // Asks again: the question as it is now, when the price has moved it, else the same one.
  const again = () => {
    if (drifted) setAsked({ pool, edit, text: now });
    else void refetch();
  };
  // The next quiet ask: 15 s after the answer on screen, while the user is here.
  const refreshAt =
    live && !waiting && !result.isFetching && result.isSuccess && dataUpdatedAt > 0 ? dataUpdatedAt + QUIET_MS : null;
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
  const [elapsed, setElapsed] = useState<number | null>(null);
  const expired = expiresAt !== null && (elapsed === expiresAt || expiresAt * 1000 <= Date.now());
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = window.setTimeout(() => setElapsed(expiresAt), Math.max(0, expiresAt * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  const resume = () => {
    setPaused(false);
    again();
  };
  // The quote asked again now, for the moment the user sends: the answer to the question as it is now (moved with the
  // price, if it was), or undefined when there is none.
  const latest = async () => {
    if (!input || active.current.input !== input || waiting || expired || !result.isSuccess || result.isPlaceholderData)
      return;
    if (drifted) setAsked({ pool, edit, text: now });
    try {
      const data = await client.fetchQuery({
        queryKey: [...queryKeys.pool(pool), route, now],
        queryFn: ({ signal }) => ask(now, signal),
        staleTime: 0,
        retry,
      });
      if (active.current.input !== input || data.expiresAt * 1000 <= Date.now()) return;
      const reviewRequired = drifted || active.current.now !== now || needsReview(result.data, data);
      return { ...data, reviewRequired };
    } catch (error) {
      if (error instanceof ApiError || isCancelledError(error)) return;
      throw error;
    }
  };
  return {
    ...result,
    error: waiting ? null : result.error,
    waiting,
    idle: text === null,
    paused: !live || result.isPaused,
    expired,
    resume,
    latest,
    refreshAt,
  };
}
