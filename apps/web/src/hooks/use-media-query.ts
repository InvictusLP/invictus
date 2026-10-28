import { useSyncExternalStore } from 'react';

/**
 * Whether the viewport matches a media query, such as a breakpoint of DESIGN.md (`(width >= 1024px)`). On the
 * server, and until the page is there, it is `false`: a layout that depends on it starts as the narrow one.
 */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', notify);
      return () => list.removeEventListener('change', notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
