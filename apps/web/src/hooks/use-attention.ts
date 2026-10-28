import { useEffect, useState } from 'react';

/** What counts as the user being there: any of these on the page. */
const SIGNS = ['pointerdown', 'pointermove', 'click', 'focusin', 'keydown', 'wheel', 'touchstart'] as const;

/**
 * Whether the user is looking at the page: the tab is shown and they did something on it in the last `idleMs`. It
 * turns false when the tab is hidden or the user stops for that long, and true again on their next sign of life.
 */
export function useAttention(idleMs: number) {
  const [present, setPresent] = useState(true);
  useEffect(() => {
    let timer = 0;
    const wake = () => {
      window.clearTimeout(timer);
      if (document.hidden) {
        setPresent(false);
        return;
      }
      setPresent(true);
      timer = window.setTimeout(() => setPresent(false), idleMs);
    };
    wake();
    for (const sign of SIGNS) window.addEventListener(sign, wake, { passive: true });
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearTimeout(timer);
      for (const sign of SIGNS) window.removeEventListener(sign, wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [idleMs]);
  return present;
}
