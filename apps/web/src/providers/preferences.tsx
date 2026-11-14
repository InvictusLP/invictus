'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { localText } from '@/lib/local-text';
import { DEFAULT_PREFERENCES, type Preferences, readPreferences } from '@/lib/preference-values';

// The settings of this browser, kept in localStorage; a signed-in account's settings are read from the API and replace
// them, and a change of one is sent to it (`account-settings.tsx`). What a setting may be is decided in `lib/preference-values`, on the way in and on the way out.

const KEY = 'invictus:preferences';
const DEFAULTS = DEFAULT_PREFERENCES;
const read = readPreferences;

// Read once and then from memory, and a burst of changes written once (`lib/local-text`). With storage switched off
// or full, the settings live as long as the page does, so a control still does what it says.
const stored = localText(KEY);
let cachedText: string | null | undefined;
let cached = DEFAULTS;

/** The same object for the same stored text, so a component re-renders only when a preference changed. */
const snapshot = () => {
  const text = stored.get();
  if (text !== cachedText) {
    cachedText = text;
    cached = read(text);
  }
  return cached;
};

// A null change requests server defaults rather than sending browser defaults as values.
type Listener = (change: Partial<Preferences> | null, after: Preferences) => void;
const listeners = new Set<Listener>();

/** Tells `listener` of each change the user makes (not of one `applyPreferences` makes); returns how to stop. */
export const onPreferencesChange = (listener: Listener) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Writes a change, checked as every stored value is, without telling the listeners: for what the API answered. */
export const applyPreferences = (change: Partial<Preferences>) => {
  // What is kept is what passes the same check as what is read: a change that is not a valid setting changes
  // nothing, whoever asked for it.
  stored.set(JSON.stringify(read(JSON.stringify({ ...snapshot(), ...change }))));
};

type PreferencesContext = Preferences & {
  set: (change: Partial<Preferences>) => void;
  /** Resets browser preferences and requests server defaults for account settings. */
  reset: () => void;
};
const Context = createContext<PreferencesContext>({ ...DEFAULTS, set: () => {}, reset: () => {} });

export function PreferencesProvider({ children }: { children: ReactNode }) {
  // The server and the first render use the defaults; the stored values arrive right after, without a mismatch.
  const preferences = useSyncExternalStore(stored.subscribe, snapshot, () => DEFAULTS);
  const set = useCallback((change: Partial<Preferences>) => {
    applyPreferences(change);
    const after = snapshot();
    for (const listener of listeners) listener(change, after);
  }, []);
  const reset = useCallback(() => {
    stored.set(null);
    const after = snapshot();
    for (const listener of listeners) listener(null, after);
  }, []);
  // The theme is a mark on the page that the stylesheet reads (`app/themes.css`).
  useEffect(() => {
    document.documentElement.dataset.theme = preferences.theme;
  }, [preferences.theme]);
  const value = useMemo(() => ({ ...preferences, set, reset }), [preferences, set, reset]);
  return <Context value={value}>{children}</Context>;
}

export const usePreferences = () => useContext(Context);
