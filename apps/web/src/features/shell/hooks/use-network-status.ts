import { networkStatusSchema } from '@invictus/schemas';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { get, LANES, laneOptions, queryKeys } from '@/api';

/** How often the frame reads the chains again. Prices and fees in a footer do not need the pace of a list. */
const REFRESH_MS = LANES.candidate.everyMs;

/**
 * The native prices, the cost of a swap and the RPC providers of each chain, with how long the API took to answer:
 * that round trip, measured here in the browser, is the ping of the footer. One request serves every reader of it.
 */
export function useNetworkStatus(enabled = true) {
  return useQuery({
    enabled,
    queryKey: queryKeys.network(),
    queryFn: async ({ signal }) => {
      const sent = performance.now();
      const status = await get('/v1/network', networkStatusSchema, { signal });
      return { ...status, pingMs: Math.round(performance.now() - sent) };
    },
    ...laneOptions('candidate'),
    staleTime: REFRESH_MS,
    retry: false,
  });
}

/**
 * The frames this tab drew in the last second, counted from the browser's own frame clock. Null until a full second
 * was counted, and while the tab is hidden, when the browser draws nothing.
 */
export function useFps() {
  const [fps, setFps] = useState<number | null>(null);
  useEffect(() => {
    let frames = 0;
    let since = performance.now();
    let handle = requestAnimationFrame(function count(now) {
      frames += 1;
      if (now - since >= 1000) {
        setFps(Math.round((frames * 1000) / (now - since)));
        frames = 0;
        since = now;
      }
      handle = requestAnimationFrame(count);
    });
    const onVisibility = () => {
      // A hidden tab is not drawn: the count starts again when it is back.
      frames = 0;
      since = performance.now();
      if (document.hidden) setFps(null);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(handle);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  return fps;
}
