import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, createFrameBatch, get, LANES, type LiveStatus, laneOptions, liveClient, queryKeys } from '@/api';
import {
  type CandleInterval,
  candlePageSchema,
  depthSchema,
  type PoolPathIdentity,
  poolDetailSchema,
  poolStatsSchema,
} from '@/internal/schemas/public';
import { poolKeyOf, poolPath, poolTopic } from '../model/listed';
import { foldDeltas, fromSnapshot, type PoolLive } from '../model/live';

/** The newest candles a chart opens with; older ones are read as it scrolls back (docs/web-api.md). */
const FIRST_CANDLES = 1000;

/** One more attempt, and only for a failure that may pass by itself: never for "not found" or a refusal. */
const retryOnce = (failures: number, error: unknown) =>
  failures < 1 && error instanceof ApiError && (error.kind === 'network' || error.kind === 'server');

/** The pool, as the workstation opens it: its price, reserves, trust, intervals and whether a deposit is possible. */
export const usePoolDetail = (identity: PoolPathIdentity) =>
  useQuery({
    queryKey: queryKeys.pool(poolKeyOf(identity)),
    queryFn: ({ signal }) => get(poolPath(identity), poolDetailSchema, { signal }),
    staleTime: 30_000,
    retry: retryOnce,
  });

/** A page of candles of one interval, the newest `FIRST_CANDLES` or those before `before`. */
export const candlesOf = (
  identity: PoolPathIdentity,
  interval: CandleInterval,
  before?: number,
  unit: 'quote' | 'usd' = 'quote',
) => ({
  queryKey: [...queryKeys.candles(poolKeyOf(identity), interval), before ?? 'newest', unit] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    get(`${poolPath(identity)}/candles`, candlePageSchema, {
      params: { interval, limit: FIRST_CANDLES, before, unit },
      signal,
    }),
  staleTime: 60_000,
  retry: retryOnce,
});

/**
 * How the pool traded in each window and who provides its liquidity. The windows move with every swap but are read
 * once a minute: the live state already moves the price, and a minute is the finest step of the shortest window's
 * figures that a reader can act on (docs/cost.md: one cached answer per pool, whoever reads it).
 */
export const usePoolStats = (identity: PoolPathIdentity) =>
  useQuery({
    queryKey: queryKeys.poolStats(poolKeyOf(identity)),
    queryFn: ({ signal }) => get(`${poolPath(identity)}/stats`, poolStatsSchema, { signal }),
    staleTime: LANES.dormant.everyMs,
    ...laneOptions('dormant'),
    placeholderData: (before) => before,
    retry: retryOnce,
  });

/**
 * The pool's liquidity in bins around its price. Read again when the live state says the liquidity map changed
 * (`liquidityRevision`), never on a timer.
 */
export const useDepth = (identity: PoolPathIdentity, revision: number | null) =>
  useQuery({
    queryKey: [...queryKeys.depth(poolKeyOf(identity)), revision ?? 'first'] as const,
    queryFn: ({ signal }) => get(`${poolPath(identity)}/depth`, depthSchema, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: (before) => before,
    retry: retryOnce,
  });

/**
 * The pool's live state: one subscription on the tab's live connection, its snapshot written into the query cache and
 * its deltas folded in once per animation frame (docs/cost.md). The status says whether the stream is live, so a
 * figure that stopped moving is shown as stale and never as current.
 */
export function usePoolLive(identity: PoolPathIdentity, interval: CandleInterval) {
  const client = useQueryClient();
  // Strings, so the subscription is made once per pool and interval and not again on every render.
  const poolKey = poolKeyOf(identity);
  const topic = poolTopic(identity);
  const [status, setStatus] = useState<LiveStatus>('idle');

  useEffect(() => {
    const key = queryKeys.poolLive(poolKey);
    const live = liveClient();
    setStatus(live.status());
    const offStatus = live.onStatus(setStatus);
    const batch = createFrameBatch<Parameters<typeof foldDeltas>[1][number]>((deltas) =>
      client.setQueryData<PoolLive>(key, (state) => (state ? foldDeltas(state, deltas) : state)),
    );
    const off = live.subscribe(
      topic,
      { interval, screen: 'workstation' },
      {
        onSnapshot: (message) => {
          batch.clear();
          client.setQueryData<PoolLive>(key, fromSnapshot(message));
        },
        onDelta: (message) => batch.push(message),
      },
    );
    return () => {
      batch.clear();
      off();
      offStatus();
    };
  }, [client, poolKey, topic, interval]);

  // The stream writes this entry; the query only reads it. Its function hands back what is there, so a read never
  // asks the network and never fails.
  const state = useQuery<PoolLive | null>({
    queryKey: queryKeys.poolLive(poolKey),
    queryFn: () => client.getQueryData<PoolLive>(queryKeys.poolLive(poolKey)) ?? null,
    enabled: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return { state: state.data ?? null, status, reconnect: () => liveClient().reconnect() };
}
