'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';

// The subnav tab last chosen on each page and in each workstation panel, kept so going back opens where the user
// left off (owner, 2026-10-24). Storage that is not there (the server) or refuses (a private window) only means
// nothing is kept.

const KEY = 'invictus:last-tabs';
const listeners = new Set<() => void>();
let cache: Record<string, string> | null = null;

const read = (): Record<string, string> => {
  if (cache) return cache;
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
    cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
  } catch {
    cache = {};
  }
  return cache;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Keeps `tab` as the last chosen in `scope`. */
export const rememberTab = (scope: string, tab: string) => {
  const all = read();
  if (all[scope] === tab) return;
  cache = { ...all, [scope]: tab };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {}
  for (const listener of listeners) listener();
};

/** The tab last chosen in `scope`, or null on the server and before any was chosen. */
export const useStoredTab = (scope: string) =>
  useSyncExternalStore(
    subscribe,
    () => read()[scope] ?? null,
    () => null,
  );

/** A tab that starts at the one last chosen in `scope` when it is one of `tabs`, else `fallback`, and keeps each choice. */
export function useLastTab<T extends string>(scope: string, tabs: readonly T[], fallback: T) {
  const stored = useStoredTab(scope);
  const tab = stored !== null && (tabs as readonly string[]).includes(stored) ? (stored as T) : fallback;
  const setTab = useCallback((next: T) => rememberTab(scope, next), [scope]);
  return [tab, setTab] as const;
}

/** Keeps the tab a page holds in its address as the last chosen in `scope`, however it got there. */
export const useRememberTab = (scope: string, tab: string) => {
  useEffect(() => rememberTab(scope, tab), [scope, tab]);
};
