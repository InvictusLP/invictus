// A text kept in localStorage under one key, for a store that a hook reads on every render. It is read from storage
// once and then from memory, so a render costs no storage call, and a burst of changes (a slider dragged) is written
// once, a moment after the last of them, and at the latest when the page is hidden or left. Storage that is not
// there (the server) or refuses (a private window, a full quota) only means the text lives as long as the page.

/** How long a change waits for the next one before it is written. */
const WRITE_DELAY_MS = 250;

export type LocalText = {
  /** The text, or null when none is kept. */
  get: () => string | null;
  /** Keeps a text, or forgets it with null. Every listener hears of it at once; storage a moment later. */
  set: (next: string | null) => void;
  /** Listens for a change, made here or in another tab. Returns the way to stop. */
  subscribe: (listener: () => void) => () => void;
};

export function localText(key: string): LocalText {
  // `undefined` until it is first read.
  let text: string | null | undefined;
  // A change not written yet, and the wait before it is.
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  const flush = () => {
    clearTimeout(timer);
    if (!dirty) return;
    dirty = false;
    try {
      if (text === null || text === undefined) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, text);
    } catch {
      // Kept in memory only.
    }
  };
  // Another tab wrote the same key: take its text, unless this tab has a change of its own still to write.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== key && event.key !== null) return;
    if (dirty) return;
    text = event.key === null ? null : event.newValue;
    notify();
  };
  const onHide = () => {
    if (document.visibilityState === 'hidden') flush();
  };

  return {
    get: () => {
      if (text === undefined) {
        try {
          text = window.localStorage.getItem(key);
        } catch {
          text = null;
        }
      }
      return text;
    },
    set: (next) => {
      if (next === text) return;
      text = next;
      dirty = true;
      notify();
      clearTimeout(timer);
      timer = setTimeout(flush, WRITE_DELAY_MS);
    },
    subscribe: (listener) => {
      if (listeners.size === 0) {
        window.addEventListener('storage', onStorage);
        window.addEventListener('pagehide', flush);
        document.addEventListener('visibilitychange', onHide);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          window.removeEventListener('storage', onStorage);
          window.removeEventListener('pagehide', flush);
          document.removeEventListener('visibilitychange', onHide);
          flush();
        }
      };
    },
  };
}
