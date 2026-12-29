'use client';

// What this browser already saw of the announcements: the last version of "What's new" it was shown, and the bars a
// user closed. Kept in localStorage; like every text read back from storage, it is checked before it is used.
import { useSyncExternalStore } from 'react';
import { array, type infer as Infer, object, string } from 'zod';

const KEY = 'invictus:announcements';
/** The bars remembered as closed: the API sends three at most, so the last twenty is plenty. */
const MOST_CLOSED = 20;

const seenSchema = object({
  version: string().max(64).nullable(),
  closed: array(string().max(64)).max(MOST_CLOSED),
});
type Seen = Infer<typeof seenSchema>;
const NONE: Seen = { version: null, closed: [] };

const listeners = new Set<() => void>();
let memory: string | null = null;
let cachedText: string | null | undefined;
let cached = NONE;

const storedText = () => {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return memory;
  }
};

/** The same object for the same stored text, so a reader re-renders only when something changed. */
const snapshot = () => {
  const text = storedText();
  if (text !== cachedText) {
    cachedText = text;
    try {
      const parsed = seenSchema.safeParse(JSON.parse(text ?? 'null'));
      cached = parsed.success ? parsed.data : NONE;
    } catch {
      cached = NONE;
    }
  }
  return cached;
};

const keep = (seen: Seen) => {
  const text = JSON.stringify(seen);
  memory = text;
  try {
    window.localStorage.setItem(KEY, text);
  } catch {
    // Storage is off or full: what was seen is kept for this page only.
  }
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};

/** What was seen. The server and the first render see nothing, so no bar or dialog is in the prerendered page. */
export const useSeen = () => useSyncExternalStore(subscribe, snapshot, () => null);

export const markVersionSeen = (version: string) => keep({ ...snapshot(), version });

export const closeBanner = (id: string) => {
  const { closed } = snapshot();
  if (!closed.includes(id)) keep({ ...snapshot(), closed: [...closed, id].slice(-MOST_CLOSED) });
};

// "What's new" from the menu: a request to open the slides again, from anywhere in the frame.
const openers = new Set<() => void>();
export const onOpenUpdates = (open: () => void) => {
  openers.add(open);
  return () => {
    openers.delete(open);
  };
};
export const openUpdates = () => {
  for (const open of openers) open();
};
