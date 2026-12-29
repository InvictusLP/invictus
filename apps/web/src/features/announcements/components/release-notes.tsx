'use client';

import { useIsFetching } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { useAnnouncements } from '../hooks/use-announcements';
import { markVersionSeen, onOpenUpdates, useSeen } from '../model/seen';

const UpdatesDialog = dynamic(() => import('./updates-dialog').then((m) => m.UpdatesDialog), { ssr: false });

/** A new visitor has no previous release. The manual entry stays available regardless of version. */
export function ReleaseNotes() {
  const { data } = useAnnouncements();
  const seen = useSeen();
  const version = data?.version ?? null;
  const count = data?.updates.length ?? 0;
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  if (open && !loaded) setLoaded(true);
  const loading = useIsFetching({ queryKey: ['pools'], predicate: (query) => query.state.data === undefined });
  useEffect(() => onOpenUpdates(() => setOpen(true)), []);
  useEffect(() => {
    if (!seen || !version || seen.version === version) return;
    if (seen.version === null) {
      markVersionSeen(version);
      return;
    }
    if (!count || loading || open) return;
    // Give the list a paint before fetching this optional dialog.
    let idle: number | undefined;
    let timer: number | undefined;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const show = () => setOpen(true);
        if (typeof window.requestIdleCallback === 'function')
          idle = window.requestIdleCallback(show, { timeout: 3000 });
        else timer = window.setTimeout(show, 1500);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [seen, version, count, loading, open]);
  return open || loaded ? (
    <UpdatesDialog version={version} updates={data?.updates ?? []} open={open} setOpen={setOpen} />
  ) : null;
}
