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

// The settings of this browser, kept in localStorage until accounts exist; then the settings of an account replace
// them (WP-63). What a setting may be is decided in `lib/preference-values`, on the way in and on the way out.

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

type PreferencesContext = Preferences & {
  set: (change: Partial<Preferences>) => void;
  /** Puts every setting back to what a new browser starts with. */
  reset: () => void;
};
const Context = createContext<PreferencesContext>({ ...DEFAULTS, set: () => {}, reset: () => {} });

export function PreferencesProvider({ children }: { children: ReactNode }) {
  // The server and the first render use the defaults; the stored values arrive right after, without a mismatch.
  const preferences = useSyncExternalStore(stored.subscribe, snapshot, () => DEFAULTS);
  const set = useCallback((change: Partial<Preferences>) => {
    // What is kept is what passes the same check as what is read: a change that is not a valid setting changes
    // nothing, whoever asked for it.
    stored.set(JSON.stringify(read(JSON.stringify({ ...snapshot(), ...change }))));
  }, []);
  const reset = useCallback(() => stored.set(null), []);
  // The theme is a mark on the page that the stylesheet reads (`app/themes.css`).
  useEffect(() => {
    document.documentElement.dataset.theme = preferences.theme;
  }, [preferences.theme]);
  const value = useMemo(() => ({ ...preferences, set, reset }), [preferences, set, reset]);
  return <Context value={value}>{children}</Context>;
}

export const usePreferences = () => useContext(Context);
