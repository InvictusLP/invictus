'use client';

import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';
import { notices } from '@/components/ui/toast';
import { configureSounds, soundFor } from '@/lib/sounds';
import { usePreferences } from '@/providers/preferences';
import { type Alert, inbox } from '../model/inbox';

const NONE: readonly Alert[] = [];

/** The alerts of the inbox, newest first, kept current. Empty while the page is drawn on the server. */
export const useInbox = () => useSyncExternalStore(inbox.subscribe, inbox.list, () => NONE);

/**
 * Connects the inbox to the app: which alerts are on, from the settings; how one is shown as a toast, red when a
 * range is left and amber near an edge; and how its page is opened. Mounted once, in the terminal's layout. It draws
 * nothing.
 */
export function AlertCenter() {
  const { alertOutOfRange, alertNearEdge, alertFeesReady, alertTransactions, alertSound, alertSounds } =
    usePreferences();
  const router = useRouter();
  // The sound of each event, from the settings; the master switch turns them all off.
  useEffect(() => configureSounds({ enabled: alertSound, choices: alertSounds }), [alertSound, alertSounds]);
  useEffect(() => {
    inbox.configure({
      on: {
        'out-of-range': alertOutOfRange,
        'near-edge': alertNearEdge,
        'fees-ready': alertFeesReady,
        transaction: alertTransactions,
      },
      toast: (alert, open) => {
        // A transaction already has its toast where it was confirmed, and fees ready have none yet; the inbox keeps them.
        if (alert.kind !== 'out-of-range' && alert.kind !== 'near-edge') return;
        const show = alert.kind === 'out-of-range' ? notices.rangeLeft : notices.rangeNearEdge;
        show(alert.title, alert.subject ?? alert.id, open);
        soundFor(alert.kind);
      },
      navigate: (href) => router.push(href as Route),
    });
  }, [alertOutOfRange, alertNearEdge, alertFeesReady, alertTransactions, router]);
  return null;
}
