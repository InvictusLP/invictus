'use client';

import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useCallback } from 'react';
import { useSendOperation } from '@/features/actions';
import type { PoolSummary } from '@/internal/schemas/public';
import { formatUsdWhole } from '@/lib/format';
import { poolRoute, zapRoute } from '@/lib/routes';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { poolSubject } from '../model/listed';

type ZapPool = Pick<PoolSummary, 'identity' | 'base' | 'quote'>;

/** A list zap submits the selected amount once; its global operation watcher owns progress across navigation. */
export function useQuickZap() {
  const { zapUsd, zapAfter } = usePreferences();
  const auth = useAuth();
  const router = useRouter();
  const send = useSendOperation();
  return useCallback(
    (pool: ZapPool) => {
      if (auth.status === 'signed-out') return auth.signIn();
      if (auth.status !== 'signed-in') return;
      const pair = `${pool.base.symbol} / ${pool.quote.symbol}`;
      const open = (href: Route, always: boolean) => {
        if (zapAfter === 'new-tab') {
          window.open(href, '_blank', 'noopener');
          return;
        }
        if (zapAfter === 'nothing' && !always) return;
        router.push(href);
      };
      // Without an amount, the workstation lets the user choose one before starting anything.
      if (zapUsd <= 0) return open(zapRoute(pool.identity, zapUsd), true);
      const amount = formatUsdWhole(zapUsd);
      void send({
        kind: 'zap',
        subjects: [poolSubject(pool.identity)],
        chain: pool.identity.chain,
        summary: `Zap ${amount} into ${pair}`,
        progress: `Zapping ${amount} into ${pair}`,
        done: `Zapped ${amount} into ${pair}`,
      });
      open(poolRoute(pool.identity), false);
    },
    [zapUsd, zapAfter, auth, router, send],
  );
}
