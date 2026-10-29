'use client';

import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useCallback } from 'react';
import type { PoolSummary } from '@/internal/schemas/public';
import { zapRoute } from '@/lib/routes';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';

type ZapPool = Pick<PoolSummary, 'identity'>;

/**
 * A list's zap opens the pool's workstation with the user's zap amount filled in, in a new tab when the user asked
 * for that. Nothing is sent from the list: a zap goes in its tokens' base units at a quote of the pool (ADR-0189),
 * which only the workstation asks for and shows.
 */
export function useQuickZap() {
  const { zapUsd, zapAfter } = usePreferences();
  const auth = useAuth();
  const router = useRouter();
  return useCallback(
    (pool: ZapPool) => {
      if (auth.status === 'signed-out') return auth.signIn();
      if (auth.status !== 'signed-in') return;
      const href: Route = zapRoute(pool.identity, zapUsd);
      if (zapAfter === 'new-tab') window.open(href, '_blank', 'noopener');
      else router.push(href);
    },
    [zapUsd, zapAfter, auth, router],
  );
}
