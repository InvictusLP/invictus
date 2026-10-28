import { useQuery } from '@tanstack/react-query';
import { get, laneOptions, queryKeys } from '@/api';
import { announcementsSchema } from '@/internal/schemas/public';

/**
 * The announcements, read once a minute while the tab is visible (the slow lane): a warning of an update of the
 * servers reaches an open terminal within a minute, and nobody is asked to reload. One request serves the bar and the
 * dialog.
 */
export function useAnnouncements() {
  return useQuery({
    queryKey: queryKeys.announcements(),
    queryFn: ({ signal }) => get('/v1/announcements', announcementsSchema, { signal }),
    ...laneOptions('dormant'),
    staleTime: 60_000,
    retry: false,
  });
}
