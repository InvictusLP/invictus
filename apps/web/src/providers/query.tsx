'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { ApiError } from '@/api/errors';

// The API answers from stored state and says how old a value is, so a query is not refetched on every focus: live
// values arrive through the subscription and are written into the cache. One retry, because a second failure is
// shown as an error with a "Retry" button, not hidden behind a spinner. A failure no second try can fix (a refusal, a
// wrong shape, a route not served yet) is shown at once.
const retry = (failures: number, error: unknown) => failures < 1 && !(error instanceof ApiError && !error.retryable);

const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { staleTime: 15_000, gcTime: 5 * 60_000, retry, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });

/** The query client, created once per browser session. */
export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(createQueryClient);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
